import crypto from 'node:crypto';
import { and, desc, eq, lt, ne } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type { ApiTokenDTO, ApiTokenScope, AuthSessionDTO } from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import { apiTokens, authSessions, authUsers } from '../db/schema.js';

export const SESSION_COOKIE_NAME = 'partdesk_sid';
const SESSION_TTL_SHORT_MS = 24 * 60 * 60 * 1000; // 24 hours
const SESSION_TTL_LONG_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000; // update DB at most once per 5 min

// scrypt parameters: memory-hard (16MB), fast enough (~35ms) on NAS/VPS
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export interface AuthContext {
  userId: string;
  username: string;
  totpEnabled: boolean;
  method: 'session' | 'token';
  sessionId?: string;
  tokenId?: string;
  scope: ApiTokenScope | 'session';
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length, { N, r, p });
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

// ============================================================================
// Pure Node.js RFC 4648 Base32 & RFC 6238 TOTP (6 digits, 30s period, SHA-1)
// ============================================================================
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(str: string): Buffer {
  const cleaned = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function buildTotpUri(username: string, secret: string, issuer = 'PartDesk'): string {
  const label = encodeURIComponent(`${issuer}:${username}`);
  const iss = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

export function generateTotpCode(secret: string, timeMs = Date.now(), stepOffset = 0): string {
  const key = base32Decode(secret);
  const counter = Math.floor(timeMs / 1000 / 30) + stepOffset;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const codeInt =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return String(codeInt).padStart(6, '0');
}

// Track recently used TOTP codes to prevent replay within 90s
const usedTotpCodes = new Map<string, number>();

export function verifyTotpCode(secret: string, rawCode: string, userIdForReplay?: string): boolean {
  const code = rawCode.replace(/\s|-/g, '').trim();
  if (!/^\d{6}$/.test(code)) return false;

  const now = Date.now();
  // Prune old replay entries
  if (usedTotpCodes.size > 200) {
    for (const [k, exp] of usedTotpCodes) {
      if (exp < now) usedTotpCodes.delete(k);
    }
  }

  const codeBuf = Buffer.from(code, 'utf8');
  for (const offset of [-1, 0, 1]) {
    const expected = generateTotpCode(secret, now, offset);
    const expBuf = Buffer.from(expected, 'utf8');
    if (crypto.timingSafeEqual(codeBuf, expBuf)) {
      if (userIdForReplay) {
        const counter = Math.floor(now / 1000 / 30) + offset;
        const replayKey = `${userIdForReplay}:${counter}:${code}`;
        if (usedTotpCodes.has(replayKey)) return false;
        usedTotpCodes.set(replayKey, now + 90_000);
      }
      return true;
    }
  }
  return false;
}

export function generateRecoveryCodes(count = 8): { plain: string[]; hashes: string[] } {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plain.push(formatted);
    hashes.push(sha256Hex(formatted.replace(/-/g, '')));
  }
  return { plain, hashes };
}

// ============================================================================
// Cookie Parsing & Serialization
// ============================================================================
export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

export function buildSessionCookie(
  rawToken: string,
  maxAgeSec: number,
  isSecure: boolean
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(isSecure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

// ============================================================================
// Rate Limiter (Sliding Window Brute-Force Protection)
// ============================================================================
interface RateBucket {
  failures: number[];
  lockedUntil: number;
}

export class LoginRateLimiter {
  private buckets = new Map<string, RateBucket>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly lockMs: number;

  constructor(maxAttempts = 5, windowMs = 15 * 60 * 1000, lockMs = 15 * 60 * 1000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.lockMs = lockMs;
  }

  check(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const bucket = this.buckets.get(key);
    if (!bucket) return { allowed: true, retryAfterSec: 0 };
    if (bucket.lockedUntil > now) {
      return {
        allowed: false,
        retryAfterSec: Math.ceil((bucket.lockedUntil - now) / 1000),
      };
    }
    bucket.failures = bucket.failures.filter((t) => now - t < this.windowMs);
    if (bucket.failures.length === 0) {
      this.buckets.delete(key);
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(key: string): { locked: boolean; retryAfterSec: number; remaining: number } {
    const now = Date.now();
    if (this.buckets.size > 5000) {
      for (const [k, b] of this.buckets) {
        if (b.lockedUntil <= now && b.failures.every((t) => now - t >= this.windowMs)) {
          this.buckets.delete(k);
        }
      }
    }
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { failures: [], lockedUntil: 0 };
      this.buckets.set(key, bucket);
    }
    bucket.failures = bucket.failures.filter((t) => now - t < this.windowMs);
    bucket.failures.push(now);
    if (bucket.failures.length >= this.maxAttempts) {
      bucket.lockedUntil = now + this.lockMs;
      return { locked: true, retryAfterSec: Math.ceil(this.lockMs / 1000), remaining: 0 };
    }
    return {
      locked: false,
      retryAfterSec: 0,
      remaining: Math.max(0, this.maxAttempts - bucket.failures.length),
    };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}

// ============================================================================
// DB Operations: Users, Sessions, API Tokens
// ============================================================================
export function hasAdminUser(ctx: DbContext): boolean {
  const row = ctx.sqlite.prepare('SELECT COUNT(*) as c FROM auth_users').get() as { c: number };
  return row.c > 0;
}

export function getAdminUser(ctx: DbContext) {
  return ctx.db.select().from(authUsers).limit(1).get() ?? null;
}

export function createAdminUser(ctx: DbContext, username: string, password: string) {
  const now = Date.now();
  const id = 'usr_admin';
  const passwordHash = hashPassword(password);
  ctx.db
    .insert(authUsers)
    .values({
      id,
      username: username.trim(),
      passwordHash,
      totpSecret: '',
      totpEnabled: 0,
      totpRecoveryHashesJson: '[]',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return ctx.db.select().from(authUsers).where(eq(authUsers.id, id)).get()!;
}

export function bootstrapAdminFromEnv(ctx: DbContext): void {
  if (hasAdminUser(ctx)) return;
  const envPass = (process.env.PARTDESK_ADMIN_PASSWORD || '').trim();
  if (!envPass || envPass.length < 8) return;
  const envUser = (process.env.PARTDESK_ADMIN_USER || 'admin').trim() || 'admin';
  createAdminUser(ctx, envUser, envPass);
}

export function createSession(
  ctx: DbContext,
  userId: string,
  opts: { rememberMe?: boolean; ip?: string; userAgent?: string }
): { sessionId: string; rawToken: string; maxAgeSec: number } {
  const now = Date.now();
  const ttlMs = opts.rememberMe ? SESSION_TTL_LONG_MS : SESSION_TTL_SHORT_MS;
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const sessionId = `ses_${nanoid(12)}`;

  // Prune expired sessions opportunistically
  ctx.db.delete(authSessions).where(lt(authSessions.expiresAt, now)).run();

  ctx.db
    .insert(authSessions)
    .values({
      id: sessionId,
      userId,
      tokenHash,
      userAgent: (opts.userAgent || '').slice(0, 300),
      ip: (opts.ip || '').slice(0, 64),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + ttlMs,
    })
    .run();

  return { sessionId, rawToken, maxAgeSec: Math.floor(ttlMs / 1000) };
}

export function authenticateSessionCookie(
  ctx: DbContext,
  rawToken: string | undefined,
  clientIp?: string
): AuthContext | null {
  if (!rawToken || rawToken.length < 20) return null;
  const tokenHash = sha256Hex(rawToken);
  const ses = ctx.db
    .select()
    .from(authSessions)
    .where(eq(authSessions.tokenHash, tokenHash))
    .get();
  if (!ses) return null;
  const now = Date.now();
  if (ses.expiresAt <= now) {
    ctx.db.delete(authSessions).where(eq(authSessions.id, ses.id)).run();
    return null;
  }
  const user = ctx.db.select().from(authUsers).where(eq(authUsers.id, ses.userId)).get();
  if (!user) return null;

  if (now - ses.lastSeenAt > LAST_SEEN_THROTTLE_MS) {
    ctx.db
      .update(authSessions)
      .set({ lastSeenAt: now, ...(clientIp ? { ip: clientIp.slice(0, 64) } : {}) })
      .where(eq(authSessions.id, ses.id))
      .run();
  }

  return {
    userId: user.id,
    username: user.username,
    totpEnabled: user.totpEnabled === 1,
    method: 'session',
    sessionId: ses.id,
    scope: 'session',
  };
}

export function deleteSessionByCookie(ctx: DbContext, rawToken: string | undefined): void {
  if (!rawToken) return;
  const tokenHash = sha256Hex(rawToken);
  ctx.db.delete(authSessions).where(eq(authSessions.tokenHash, tokenHash)).run();
}

export function listUserSessions(
  ctx: DbContext,
  userId: string,
  currentSessionId?: string
): AuthSessionDTO[] {
  const now = Date.now();
  ctx.db.delete(authSessions).where(lt(authSessions.expiresAt, now)).run();
  const rows = ctx.db
    .select()
    .from(authSessions)
    .where(eq(authSessions.userId, userId))
    .orderBy(desc(authSessions.lastSeenAt))
    .all();
  return rows.map((r) => ({
    id: r.id,
    ip: r.ip,
    userAgent: r.userAgent,
    createdAt: r.createdAt,
    lastSeenAt: r.lastSeenAt,
    expiresAt: r.expiresAt,
    isCurrent: r.id === currentSessionId,
  }));
}

export function revokeSessionById(ctx: DbContext, userId: string, sessionId: string): boolean {
  const res = ctx.db
    .delete(authSessions)
    .where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, userId)))
    .run();
  return res.changes > 0;
}

export function revokeOtherSessions(
  ctx: DbContext,
  userId: string,
  keepSessionId?: string
): number {
  if (keepSessionId) {
    const res = ctx.db
      .delete(authSessions)
      .where(and(eq(authSessions.userId, userId), ne(authSessions.id, keepSessionId)))
      .run();
    return res.changes;
  }
  const res = ctx.db.delete(authSessions).where(eq(authSessions.userId, userId)).run();
  return res.changes;
}

export function createApiToken(
  ctx: DbContext,
  userId: string,
  opts: { name: string; scope: ApiTokenScope; expiresInDays?: number | null }
): { rawToken: string; item: ApiTokenDTO } {
  const now = Date.now();
  const id = `tok_${nanoid(10)}`;
  const rawToken = `pd_${crypto.randomBytes(24).toString('hex')}`;
  const tokenPrefix = rawToken.slice(0, 11);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt =
    opts.expiresInDays && opts.expiresInDays > 0
      ? now + opts.expiresInDays * 24 * 60 * 60 * 1000
      : null;

  ctx.db
    .insert(apiTokens)
    .values({
      id,
      userId,
      name: opts.name.trim(),
      tokenPrefix,
      tokenHash,
      scope: opts.scope,
      lastUsedAt: null,
      lastUsedIp: '',
      expiresAt,
      createdAt: now,
    })
    .run();

  return {
    rawToken,
    item: {
      id,
      name: opts.name.trim(),
      tokenPrefix,
      scope: opts.scope,
      lastUsedAt: null,
      lastUsedIp: '',
      expiresAt,
      createdAt: now,
    },
  };
}

export function listApiTokens(ctx: DbContext, userId: string): ApiTokenDTO[] {
  const rows = ctx.db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt))
    .all();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    tokenPrefix: r.tokenPrefix,
    scope: (r.scope as ApiTokenScope) || 'mcp',
    lastUsedAt: r.lastUsedAt ?? null,
    lastUsedIp: r.lastUsedIp,
    expiresAt: r.expiresAt ?? null,
    createdAt: r.createdAt,
  }));
}

export function deleteApiToken(ctx: DbContext, userId: string, tokenId: string): boolean {
  const res = ctx.db
    .delete(apiTokens)
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId)))
    .run();
  return res.changes > 0;
}

export function authenticateBearerToken(
  ctx: DbContext,
  rawToken: string | undefined,
  clientIp?: string
): AuthContext | null {
  if (!rawToken || !rawToken.startsWith('pd_') || rawToken.length < 20) return null;
  const tokenHash = sha256Hex(rawToken);
  const tok = ctx.db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.tokenHash, tokenHash))
    .get();
  if (!tok) return null;
  const now = Date.now();
  if (tok.expiresAt && tok.expiresAt <= now) return null;
  const user = ctx.db.select().from(authUsers).where(eq(authUsers.id, tok.userId)).get();
  if (!user) return null;

  if (!tok.lastUsedAt || now - tok.lastUsedAt > 60_000) {
    ctx.db
      .update(apiTokens)
      .set({ lastUsedAt: now, ...(clientIp ? { lastUsedIp: clientIp.slice(0, 64) } : {}) })
      .where(eq(apiTokens.id, tok.id))
      .run();
  }

  return {
    userId: user.id,
    username: user.username,
    totpEnabled: user.totpEnabled === 1,
    method: 'token',
    tokenId: tok.id,
    scope: (tok.scope as ApiTokenScope) || 'mcp',
  };
}

/**
 * Least-privilege scope check for Bearer API tokens.
 * Interactive admin sessions (`scope === 'session'`) have full access.
 */
export function isRequestAllowedForAuth(
  auth: AuthContext,
  method: string,
  pathname: string
): boolean {
  if (auth.scope === 'session') return true;

  const upperMethod = method.toUpperCase();

  // API tokens can NEVER mutate auth/passwords/2FA/tokens or overwrite the whole DB via restore
  if (pathname.startsWith('/api/v1/auth/')) return false;
  if (pathname === '/api/v1/system/restore/json') return false;
  if (pathname.startsWith('/api/v1/system/backup/')) return false;

  if (auth.scope === 'admin') {
    return true;
  }

  if (auth.scope === 'mcp') {
    if (pathname === '/mcp' || pathname.startsWith('/mcp/')) return true;
    if (pathname.startsWith('/api/v1/agent/')) return true;
    if (upperMethod === 'GET') {
      if (
        pathname.startsWith('/api/v1/parts') ||
        pathname.startsWith('/api/v1/containers') ||
        pathname.startsWith('/api/v1/bom/') ||
        pathname === '/api/v1/restock' ||
        pathname === '/api/v1/system/stats' ||
        pathname.startsWith('/uploads/')
      ) {
        return true;
      }
    }
    return false;
  }

  // 'read' scope: strictly GET read-only on inventory, containers, BOMs, restock, stats, agent reads, uploads
  if (auth.scope === 'read') {
    if (upperMethod !== 'GET' && upperMethod !== 'HEAD') return false;
    if (pathname.startsWith('/api/v1/settings')) return false;
    if (pathname.startsWith('/api/v1/rtsp/')) return false;
    return (
      pathname.startsWith('/api/v1/parts') ||
      pathname.startsWith('/api/v1/containers') ||
      pathname.startsWith('/api/v1/bom/') ||
      pathname === '/api/v1/restock' ||
      pathname === '/api/v1/system/stats' ||
      pathname.startsWith('/api/v1/agent/') ||
      pathname.startsWith('/uploads/')
    );
  }

  return false;
}

export function consumeRecoveryCode(ctx: DbContext, userId: string, rawCode: string): boolean {
  const user = ctx.db.select().from(authUsers).where(eq(authUsers.id, userId)).get();
  if (!user) return false;
  const normalized = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (normalized.length !== 8) return false;
  const hash = sha256Hex(normalized);
  let hashes: string[] = [];
  try {
    hashes = JSON.parse(user.totpRecoveryHashesJson) as string[];
  } catch {
    hashes = [];
  }
  const idx = hashes.indexOf(hash);
  if (idx === -1) return false;
  hashes.splice(idx, 1);
  ctx.db
    .update(authUsers)
    .set({ totpRecoveryHashesJson: JSON.stringify(hashes), updatedAt: Date.now() })
    .where(eq(authUsers.id, userId))
    .run();
  return true;
}
