import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { createDatabase, type DbContext } from './db/index.js';
import { registerAuthRoutes, getClientIp, isRequestSecure } from './routes/auth.js';
import { registerPartsRoutes } from './routes/parts.js';
import { registerContainersRoutes } from './routes/containers.js';
import { registerBomRoutes } from './routes/bom.js';
import { registerRestockRoutes } from './routes/restock.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerLcscRoutes } from './routes/lcsc.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerRtspRoutes } from './routes/rtsp.js';
import { registerAgentRoutes } from './routes/agent.js';
import { registerPcbRoutes } from './routes/pcb.js';
import {
  authenticateBearerToken,
  authenticateSessionCookie,
  bootstrapAdminFromEnv,
  isRequestAllowedForAuth,
  parseCookies,
  SESSION_COOKIE_NAME,
} from './services/auth.js';

export interface BuildAppOptions {
  dataDir?: string;
  webDistDir?: string;
  logger?: boolean;
  dbCtx?: DbContext;
  https?: { key: Buffer; cert: Buffer };
  authEnabled?: boolean;
  trustProxy?: boolean;
}

function resolveAuthEnabled(opt?: boolean): boolean {
  if (typeof opt === 'boolean') return opt;
  const raw = (process.env.AUTH_ENABLED || '').trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  return process.env.NODE_ENV === 'production';
}

function resolveTrustProxy(opt?: boolean): boolean {
  if (typeof opt === 'boolean') return opt;
  const raw = (process.env.TRUST_PROXY || '').trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return process.env.NODE_ENV === 'production';
}

const PUBLIC_API_PATHS = new Set([
  '/api/v1/health',
  '/api/v1/auth/status',
  '/api/v1/auth/setup',
  '/api/v1/auth/login',
  '/api/v1/auth/logout',
]);

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isSameOriginHeader(headerUrl: string | undefined, expectedHost: string | undefined): boolean {
  if (!headerUrl || !expectedHost) return true;
  try {
    const parsed = new URL(headerUrl);
    return parsed.host.toLowerCase() === expectedHost.split(',')[0].trim().toLowerCase();
  } catch {
    return false;
  }
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<{
  app: FastifyInstance;
  ctx: DbContext;
}> {
  const ownsDb = !opts.dbCtx;
  const ctx = opts.dbCtx ?? createDatabase(opts.dataDir);
  const authEnabled = resolveAuthEnabled(opts.authEnabled);
  const trustProxy = resolveTrustProxy(opts.trustProxy);

  if (authEnabled) {
    bootstrapAdminFromEnv(ctx);
  }

  const app = opts.https
    ? (Fastify({
        logger: opts.logger ?? false,
        trustProxy,
        https: opts.https,
      }) as unknown as FastifyInstance)
    : Fastify({ logger: opts.logger ?? false, trustProxy });

  // Strict CORS when auth is enabled (same-origin by default, or explicit CORS_ORIGIN whitelist)
  const corsOriginsRaw = (process.env.CORS_ORIGIN || '').trim();
  if (corsOriginsRaw) {
    const allowedOrigins = corsOriginsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    await app.register(cors, {
      origin: (origin, cb) => {
        if (!origin || allowedOrigins.includes(origin)) cb(null, true);
        else cb(null, false);
      },
      credentials: true,
    });
  } else {
    await app.register(cors, { origin: !authEnabled });
  }

  await app.register(multipart, {
    limits: {
      fileSize: 100 * 1024 * 1024, // 100MB (datasheets / photos / BOMs / Gerbers / 3D OBJ models)
    },
  });

  // Security headers on every response
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    if (isRequestSecure(req)) {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    const pathname = req.url.split('?')[0];
    if (pathname.startsWith('/uploads/')) {
      reply.header('Cache-Control', 'private, max-age=3600');
      const lower = pathname.toLowerCase();
      if (lower.endsWith('.svg') || lower.endsWith('.html') || lower.endsWith('.htm')) {
        // Prevent stored XSS if an SVG/HTML file is opened directly in a browser tab
        reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      }
    }
    return payload;
  });

  // Fail-closed global authentication, CSRF check & API token scope enforcement
  app.addHook('onRequest', async (req, reply) => {
    req.auth = null;
    if (!authEnabled) return;

    const pathname = req.url.split('?')[0];
    const method = req.method.toUpperCase();

    if (method === 'OPTIONS') return;

    const isProtectedSurface =
      pathname.startsWith('/api/') ||
      pathname === '/mcp' ||
      pathname.startsWith('/mcp/') ||
      pathname.startsWith('/uploads/');

    if (!isProtectedSurface) return;
    if (PUBLIC_API_PATHS.has(pathname)) return;

    const clientIp = getClientIp(req);
    const authHeader = req.headers.authorization;
    let auth = null;

    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
      const rawToken = authHeader.slice(7).trim();
      auth = authenticateBearerToken(ctx, rawToken, clientIp);
    } else {
      const cookies = parseCookies(req.headers.cookie);
      auth = authenticateSessionCookie(ctx, cookies[SESSION_COOKIE_NAME], clientIp);
    }

    if (!auth) {
      if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
        reply.header('WWW-Authenticate', 'Bearer realm="PartDesk"');
        return reply.code(401).send({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'Unauthorized: please provide Authorization: Bearer <token>' },
        });
      }
      return reply.code(401).send({
        error: { code: 'UNAUTHORIZED', message: '未登录或会话已过期，请重新登录' },
      });
    }

    // CSRF protection for Cookie-authenticated state-changing requests
    if (auth.method === 'session' && STATE_CHANGING_METHODS.has(method)) {
      const expectedHost =
        (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
        req.headers.host;
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const referer = typeof req.headers.referer === 'string' ? req.headers.referer : undefined;
      if (origin && !isSameOriginHeader(origin, expectedHost)) {
        return reply.code(403).send({
          error: { code: 'CSRF_REJECTED', message: '非法跨站请求已拦截' },
        });
      }
      if (!origin && referer && !isSameOriginHeader(referer, expectedHost)) {
        return reply.code(403).send({
          error: { code: 'CSRF_REJECTED', message: '非法跨站来源已拦截' },
        });
      }
    }

    // Least-privilege scope enforcement for API tokens
    if (!isRequestAllowedForAuth(auth, method, pathname)) {
      return reply.code(403).send({
        error: { code: 'FORBIDDEN_SCOPE', message: '当前 API Token 权限不足，无法访问该接口' },
      });
    }

    req.auth = auth;
  });

  // Serve uploaded attachments (protected by global onRequest hook above when authEnabled=true)
  await app.register(fastifyStatic, {
    root: ctx.uploadsDir,
    prefix: '/uploads/',
    decorateReply: false,
  });

  // Register REST API routes
  registerAuthRoutes(app, ctx, { authEnabled });
  registerPartsRoutes(app, ctx);
  registerContainersRoutes(app, ctx);
  registerBomRoutes(app, ctx);
  registerRestockRoutes(app, ctx);
  registerSystemRoutes(app, ctx);
  registerLcscRoutes(app, ctx);
  registerSettingsRoutes(app, ctx);
  registerAiRoutes(app, ctx);
  registerRtspRoutes(app, ctx);
  registerAgentRoutes(app, ctx);
  registerPcbRoutes(app, ctx);

  // Download LAN Root CA certificate for mobile HTTPS trust (disabled on public internet unless opted in)
  app.get('/ca.crt', async (_req, reply) => {
    const allowLanCa =
      !authEnabled || (process.env.ENABLE_LAN_CA || '').trim().toLowerCase() === 'true';
    if (!allowLanCa) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '未启用局域网根证书下载' } });
    }
    const caPath = process.env.SSL_CA_PATH || path.join(ctx.dataDir, 'certs', 'ca.crt');
    if (!fs.existsSync(caPath)) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '未配置局域网根证书' } });
    }
    const buf = fs.readFileSync(caPath);
    return reply
      .header('Content-Type', 'application/x-x509-ca-cert')
      .header('Content-Disposition', 'attachment; filename="PartDesk-LAN-CA.crt"')
      .send(buf);
  });

  // Serve built frontend static files in production if available
  const webDistDir =
    opts.webDistDir || path.resolve(import.meta.dirname, '../../web/dist');
  if (fs.existsSync(webDistDir) && fs.existsSync(path.join(webDistDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      decorateReply: true,
    });

    app.setNotFoundHandler((req, reply) => {
      if (
        req.url.startsWith('/api/') ||
        req.url.startsWith('/uploads/') ||
        req.url.startsWith('/mcp')
      ) {
        return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
      }
      return reply.sendFile('index.html');
    });
  }

  if (ownsDb) {
    app.addHook('onClose', () => {
      ctx.sqlite.close();
    });
  }

  return { app, ctx };
}
