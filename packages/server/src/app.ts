import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { createDatabase, type DbContext } from './db/index.js';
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

export interface BuildAppOptions {
  dataDir?: string;
  webDistDir?: string;
  logger?: boolean;
  dbCtx?: DbContext;
  https?: { key: Buffer; cert: Buffer };
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<{
  app: FastifyInstance;
  ctx: DbContext;
}> {
  const ownsDb = !opts.dbCtx;
  const ctx = opts.dbCtx ?? createDatabase(opts.dataDir);
  const app = opts.https
    ? (Fastify({ logger: opts.logger ?? false, https: opts.https }) as unknown as FastifyInstance)
    : Fastify({ logger: opts.logger ?? false });

  await app.register(cors, { origin: true });
  await app.register(multipart, {
    limits: {
      fileSize: 100 * 1024 * 1024, // 100MB (datasheets / photos / BOMs / Gerbers / 3D OBJ models)
    },
  });

  // Serve uploaded attachments
  await app.register(fastifyStatic, {
    root: ctx.uploadsDir,
    prefix: '/uploads/',
    decorateReply: false,
  });

  // Register REST API routes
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

  // Download LAN Root CA certificate for mobile HTTPS trust (if present)
  app.get('/ca.crt', async (_req, reply) => {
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
