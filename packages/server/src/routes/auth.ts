import type { FastifyInstance, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AuthStatusDTO } from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import { authUsers } from '../db/schema.js';
import {
  authenticateSessionCookie,
  buildClearSessionCookie,
  buildSessionCookie,
  buildTotpUri,
  consumeRecoveryCode,
  createAdminUser,
  createApiToken,
  createSession,
  deleteApiToken,
  deleteSessionByCookie,
  generateRecoveryCodes,
  generateTotpSecret,
  getAdminUser,
  hashPassword,
  hasAdminUser,
  listApiTokens,
  listUserSessions,
  LoginRateLimiter,
  parseCookies,
  revokeOtherSessions,
  revokeSessionById,
  SESSION_COOKIE_NAME,
  verifyPassword,
  verifyTotpCode,
  type AuthContext,
} from '../services/auth.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext | null;
  }
}

const setupSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2, '用户名至少 2 个字符')
    .max(32, '用户名最多 32 个字符')
    .regex(/^[a-zA-Z0-9._-]+$/, '用户名仅支持字母、数字及 . _ -'),
  password: z.string().min(8, '密码至少 8 位').max(128, '密码过长'),
});

const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名').max(64),
  password: z.string().min(1, '请输入密码').max(128),
  totpCode: z.string().trim().max(32).optional(),
  rememberMe: z.boolean().optional().default(true),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码').max(128),
  newPassword: z.string().min(8, '新密码至少 8 位').max(128, '密码过长'),
});

const totpEnableSchema = z.object({
  password: z.string().min(1, '请输入当前密码').max(128),
  code: z.string().trim().min(6, '请输入 6 位验证码').max(12),
});

const totpDisableSchema = z.object({
  password: z.string().min(1, '请输入当前密码').max(128),
  code: z.string().trim().min(6, '请输入验证码或恢复码').max(16),
});

const createTokenSchema = z.object({
  name: z.string().trim().min(1, '请输入 Token 名称').max(64),
  scope: z.enum(['read', 'mcp', 'admin']).default('mcp'),
  expiresInDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
});

export function isRequestSecure(req: FastifyRequest): boolean {
  if (req.protocol === 'https') return true;
  const xfProto = req.headers['x-forwarded-proto'];
  if (typeof xfProto === 'string' && xfProto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return false;
}

export function getClientIp(req: FastifyRequest): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.trim().slice(0, 64);
  }
  return (req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

export function registerAuthRoutes(
  app: FastifyInstance,
  ctx: DbContext,
  opts: { authEnabled: boolean }
) {
  const loginLimiter = new LoginRateLimiter(5, 15 * 60 * 1000, 15 * 60 * 1000);
  // Pending TOTP secret per userId until confirmed (10-minute TTL)
  const pendingTotp = new Map<string, { secret: string; expiresAt: number }>();

  // Minimal public health endpoint (for Docker / reverse proxy / deploy.sh)
  app.get('/api/v1/health', async () => ({ ok: true }));

  // Current authentication status (safe public info for Web UI boot)
  app.get('/api/v1/auth/status', async (req): Promise<AuthStatusDTO> => {
    if (!opts.authEnabled) {
      return {
        authEnabled: false,
        initialized: hasAdminUser(ctx),
        authenticated: true,
        authMethod: 'disabled',
      };
    }

    const initialized = hasAdminUser(ctx);
    const cookies = parseCookies(req.headers.cookie);
    const auth =
      req.auth ?? authenticateSessionCookie(ctx, cookies[SESSION_COOKIE_NAME], getClientIp(req));

    if (!auth) {
      return {
        authEnabled: true,
        initialized,
        authenticated: false,
      };
    }

    return {
      authEnabled: true,
      initialized,
      authenticated: true,
      username: auth.username,
      totpEnabled: auth.totpEnabled,
      sessionId: auth.sessionId,
      authMethod: auth.method,
    };
  });

  // First-time admin setup (only allowed when no admin user exists yet)
  app.post('/api/v1/auth/setup', async (req, reply) => {
    const ip = getClientIp(req);
    const limit = loginLimiter.check(`setup:${ip}`);
    if (!limit.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(limit.retryAfterSec))
        .send({
          error: {
            code: 'TOO_MANY_REQUESTS',
            message: `尝试过于频繁，请 ${Math.ceil(limit.retryAfterSec / 60)} 分钟后再试`,
          },
        });
    }

    if (hasAdminUser(ctx)) {
      loginLimiter.recordFailure(`setup:${ip}`);
      return reply.code(403).send({
        error: { code: 'ALREADY_INITIALIZED', message: '管理员账号已初始化，请直接登录' },
      });
    }

    const parsed = setupSchema.safeParse(req.body);
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || '参数无效';
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: msg } });
    }

    const user = createAdminUser(ctx, parsed.data.username, parsed.data.password);
    const ses = createSession(ctx, user.id, {
      rememberMe: true,
      ip,
      userAgent: String(req.headers['user-agent'] || ''),
    });

    reply.header('Set-Cookie', buildSessionCookie(ses.rawToken, ses.maxAgeSec, isRequestSecure(req)));
    return {
      authenticated: true,
      username: user.username,
      totpEnabled: false,
    };
  });

  // Login (username + password + optional TOTP / recovery code)
  app.post('/api/v1/auth/login', async (req, reply) => {
    if (!hasAdminUser(ctx)) {
      return reply.code(400).send({
        error: { code: 'NOT_INITIALIZED', message: '请先完成管理员初始化设置' },
      });
    }

    const ip = getClientIp(req);
    const ipCheck = loginLimiter.check(`ip:${ip}`);
    if (!ipCheck.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(ipCheck.retryAfterSec))
        .send({
          error: {
            code: 'TOO_MANY_REQUESTS',
            message: `登录失败次数过多，请 ${Math.ceil(ipCheck.retryAfterSec / 60)} 分钟后再试`,
          },
        });
    }

    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || '请输入用户名和密码';
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: msg } });
    }

    const { username, password, totpCode, rememberMe } = parsed.data;
    const acctKey = `acct:${ip}:${username.toLowerCase()}`;
    const acctCheck = loginLimiter.check(acctKey);
    if (!acctCheck.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(acctCheck.retryAfterSec))
        .send({
          error: {
            code: 'TOO_MANY_REQUESTS',
            message: `登录失败次数过多，请 ${Math.ceil(acctCheck.retryAfterSec / 60)} 分钟后再试`,
          },
        });
    }

    const user = getAdminUser(ctx);
    const passwordValid =
      user &&
      user.username.toLowerCase() === username.toLowerCase() &&
      verifyPassword(password, user.passwordHash);

    if (!passwordValid || !user) {
      const r1 = loginLimiter.recordFailure(`ip:${ip}`);
      const r2 = loginLimiter.recordFailure(acctKey);
      const locked = r1.locked || r2.locked;
      const retrySec = Math.max(r1.retryAfterSec, r2.retryAfterSec);
      if (locked) {
        return reply
          .code(429)
          .header('Retry-After', String(retrySec))
          .send({
            error: {
              code: 'TOO_MANY_REQUESTS',
              message: `连续登录失败，已临时锁定 ${Math.ceil(retrySec / 60)} 分钟`,
            },
          });
      }
      return reply.code(401).send({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: `用户名或密码错误（剩余 ${Math.min(r1.remaining, r2.remaining)} 次尝试）`,
        },
      });
    }

    // Check TOTP 2FA if enabled
    if (user.totpEnabled === 1 && user.totpSecret) {
      if (!totpCode) {
        return {
          authenticated: false,
          requiresTotp: true,
        };
      }
      const totpOk =
        verifyTotpCode(user.totpSecret, totpCode, user.id) ||
        consumeRecoveryCode(ctx, user.id, totpCode);
      if (!totpOk) {
        const r1 = loginLimiter.recordFailure(`ip:${ip}`);
        const r2 = loginLimiter.recordFailure(acctKey);
        if (r1.locked || r2.locked) {
          const retrySec = Math.max(r1.retryAfterSec, r2.retryAfterSec);
          return reply
            .code(429)
            .header('Retry-After', String(retrySec))
            .send({
              error: {
                code: 'TOO_MANY_REQUESTS',
                message: `验证码错误次数过多，已锁定 ${Math.ceil(retrySec / 60)} 分钟`,
              },
            });
        }
        return reply.code(401).send({
          error: { code: 'INVALID_TOTP', message: '二步验证码或恢复码无效' },
        });
      }
    }

    loginLimiter.reset(`ip:${ip}`);
    loginLimiter.reset(acctKey);

    const ses = createSession(ctx, user.id, {
      rememberMe,
      ip,
      userAgent: String(req.headers['user-agent'] || ''),
    });

    reply.header('Set-Cookie', buildSessionCookie(ses.rawToken, ses.maxAgeSec, isRequestSecure(req)));
    return {
      authenticated: true,
      username: user.username,
      totpEnabled: user.totpEnabled === 1,
    };
  });

  // Logout
  app.post('/api/v1/auth/logout', async (req, reply) => {
    const cookies = parseCookies(req.headers.cookie);
    deleteSessionByCookie(ctx, cookies[SESSION_COOKIE_NAME]);
    reply.header('Set-Cookie', buildClearSessionCookie(isRequestSecure(req)));
    return { ok: true };
  });

  // Helper: require interactive admin session for security-sensitive mutations
  function requireAdminSession(req: FastifyRequest): AuthContext | null {
    if (!opts.authEnabled) {
      const user = getAdminUser(ctx);
      if (!user) return null;
      return {
        userId: user.id,
        username: user.username,
        totpEnabled: user.totpEnabled === 1,
        method: 'session',
        scope: 'session',
      };
    }
    if (!req.auth || req.auth.method !== 'session') return null;
    return req.auth;
  }

  // Change password (invalidates all OTHER sessions)
  app.post('/api/v1/auth/password', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || '参数无效' },
      });
    }

    const user = ctx.db.select().from(authUsers).where(eq(authUsers.id, auth.userId)).get();
    if (!user || !verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
      return reply.code(401).send({
        error: { code: 'INVALID_PASSWORD', message: '当前密码不正确' },
      });
    }

    const nextHash = hashPassword(parsed.data.newPassword);
    ctx.db
      .update(authUsers)
      .set({ passwordHash: nextHash, updatedAt: Date.now() })
      .where(eq(authUsers.id, user.id))
      .run();

    const revokedOthers = revokeOtherSessions(ctx, user.id, auth.sessionId);
    return { ok: true, revokedOthers };
  });

  // Active sessions
  app.get('/api/v1/auth/sessions', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    return { items: listUserSessions(ctx, auth.userId, auth.sessionId) };
  });

  app.delete('/api/v1/auth/sessions/:id', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    const { id } = req.params as { id: string };
    const revoked = revokeSessionById(ctx, auth.userId, id);
    if (!revoked) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '会话不存在' } });
    }
    if (id === auth.sessionId) {
      reply.header('Set-Cookie', buildClearSessionCookie(isRequestSecure(req)));
    }
    return { ok: true };
  });

  app.post('/api/v1/auth/sessions/revoke-others', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    const count = revokeOtherSessions(ctx, auth.userId, auth.sessionId);
    return { ok: true, revoked: count };
  });

  // TOTP 2FA: Step 1 — generate pending secret & otpauth URI
  app.post('/api/v1/auth/totp/setup', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    const secret = generateTotpSecret();
    pendingTotp.set(auth.userId, { secret, expiresAt: Date.now() + 10 * 60 * 1000 });
    return {
      secret,
      otpauthUri: buildTotpUri(auth.username, secret, 'PartDesk'),
    };
  });

  // TOTP 2FA: Step 2 — verify code & password, enable 2FA, return one-time recovery codes
  app.post('/api/v1/auth/totp/enable', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    const parsed = totpEnableSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || '参数无效' },
      });
    }

    const user = ctx.db.select().from(authUsers).where(eq(authUsers.id, auth.userId)).get();
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return reply.code(401).send({
        error: { code: 'INVALID_PASSWORD', message: '当前密码不正确' },
      });
    }

    const pending = pendingTotp.get(auth.userId);
    if (!pending || pending.expiresAt < Date.now()) {
      return reply.code(400).send({
        error: { code: 'TOTP_SETUP_EXPIRED', message: '二维码已过期，请重新生成' },
      });
    }

    if (!verifyTotpCode(pending.secret, parsed.data.code, auth.userId)) {
      return reply.code(400).send({
        error: { code: 'INVALID_TOTP', message: '验证码不正确，请确认手机时间准确后重试' },
      });
    }

    const { plain, hashes } = generateRecoveryCodes(8);
    ctx.db
      .update(authUsers)
      .set({
        totpSecret: pending.secret,
        totpEnabled: 1,
        totpRecoveryHashesJson: JSON.stringify(hashes),
        updatedAt: Date.now(),
      })
      .where(eq(authUsers.id, user.id))
      .run();

    pendingTotp.delete(auth.userId);
    return {
      enabled: true,
      recoveryCodes: plain,
    };
  });

  // TOTP 2FA: disable (requires password + valid TOTP or recovery code)
  app.post('/api/v1/auth/totp/disable', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    const parsed = totpDisableSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || '参数无效' },
      });
    }

    const user = ctx.db.select().from(authUsers).where(eq(authUsers.id, auth.userId)).get();
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return reply.code(401).send({
        error: { code: 'INVALID_PASSWORD', message: '当前密码不正确' },
      });
    }

    if (user.totpEnabled === 1 && user.totpSecret) {
      const ok =
        verifyTotpCode(user.totpSecret, parsed.data.code, user.id) ||
        consumeRecoveryCode(ctx, user.id, parsed.data.code);
      if (!ok) {
        return reply.code(401).send({
          error: { code: 'INVALID_TOTP', message: '二步验证码或恢复码不正确' },
        });
      }
    }

    ctx.db
      .update(authUsers)
      .set({
        totpSecret: '',
        totpEnabled: 0,
        totpRecoveryHashesJson: '[]',
        updatedAt: Date.now(),
      })
      .where(eq(authUsers.id, user.id))
      .run();

    return { enabled: false };
  });

  // API Tokens management (MCP / Skill / external automation)
  app.get('/api/v1/auth/tokens', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    return { items: listApiTokens(ctx, auth.userId) };
  });

  app.post('/api/v1/auth/tokens', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    const parsed = createTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message || '参数无效' },
      });
    }
    const created = createApiToken(ctx, auth.userId, parsed.data);
    return reply.code(201).send({
      token: created.rawToken,
      item: created.item,
    });
  });

  app.delete('/api/v1/auth/tokens/:id', async (req, reply) => {
    const auth = requireAdminSession(req);
    if (!auth) {
      return reply.code(403).send({
        error: { code: 'SESSION_REQUIRED', message: '此操作需要浏览器管理员会话' },
      });
    }
    const { id } = req.params as { id: string };
    const deleted = deleteApiToken(ctx, auth.userId, id);
    if (!deleted) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Token 不存在' } });
    }
    return { deleted: true };
  });
}
