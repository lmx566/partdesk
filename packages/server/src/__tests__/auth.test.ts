import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { generateTotpCode } from '../services/auth.js';
import { getRawRtspUrl } from '../services/settings.js';
import type { DbContext } from '../db/index.js';

function extractCookie(res: { headers: Record<string, unknown> }): string {
  const sc = res.headers['set-cookie'];
  const first = Array.isArray(sc) ? String(sc[0] || '') : String(sc || '');
  return first.split(';')[0] || '';
}

describe('PartDesk Public Auth & Security Hardening', () => {
  let tmpDir: string;
  let app: FastifyInstance;
  let ctx: DbContext;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partdesk-auth-'));
    const built = await buildApp({ dataDir: tmpDir, logger: false, authEnabled: true });
    app = built.app;
    ctx = built.ctx;
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces fail-closed auth on APIs, MCP, RTSP, backups, and /uploads/*', async () => {
    // Public health & auth status work
    const health = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true });
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['x-frame-options']).toBe('DENY');

    const status = await app.inject({ method: 'GET', url: '/api/v1/auth/status' });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({
      authEnabled: true,
      initialized: false,
      authenticated: false,
    });

    // Drop a test SVG inside uploads
    fs.writeFileSync(path.join(ctx.uploadsDir, 'pcb-top.svg'), '<svg></svg>');

    // All sensitive endpoints must reject with 401
    for (const [method, url] of [
      ['GET', '/api/v1/parts'],
      ['GET', '/api/v1/system/backup/db'],
      ['GET', '/api/v1/rtsp/stream'],
      ['GET', '/uploads/pcb-top.svg'],
      ['POST', '/mcp'],
    ] as const) {
      const r = await app.inject({ method, url });
      expect(r.statusCode).toBe(401);
    }

    // First-time setup succeeds and sets HttpOnly cookie
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { username: 'admin', password: 'StrongPassword123!' },
    });
    expect(setup.statusCode).toBe(200);
    expect(setup.json().authenticated).toBe(true);
    const setCookieHeader = String(setup.headers['set-cookie'] || '');
    expect(setCookieHeader).toContain('HttpOnly');
    expect(setCookieHeader).toContain('SameSite=Lax');
    const cookie = extractCookie(setup);
    expect(cookie).toContain('partdesk_sid=');

    // Second setup attempt must be forbidden
    const setupAgain = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { username: 'hacker', password: 'AnotherPassword123!' },
    });
    expect(setupAgain.statusCode).toBe(403);

    // Authenticated session can access API and protected /uploads/*.svg with sandbox CSP
    const partsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/parts',
      headers: { cookie },
    });
    expect(partsRes.statusCode).toBe(200);

    const svgRes = await app.inject({
      method: 'GET',
      url: '/uploads/pcb-top.svg',
      headers: { cookie },
    });
    expect(svgRes.statusCode).toBe(200);
    expect(String(svgRes.headers['content-security-policy'] || '')).toContain("default-src 'none'");
  });

  it('blocks cross-origin CSRF writes on cookie sessions and rate-limits login brute force', async () => {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { username: 'admin', password: 'StrongPassword123!' },
    });
    const cookie = extractCookie(setup);

    // Cross-site Origin must be rejected
    const csrfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      headers: {
        cookie,
        host: 'parts.example.com',
        origin: 'https://evil.attacker.com',
      },
      payload: { name: '10k 0603', category: '电阻', qty: 10 },
    });
    expect(csrfRes.statusCode).toBe(403);
    expect(csrfRes.json().error.code).toBe('CSRF_REJECTED');

    // Same-origin passes
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      headers: {
        cookie,
        host: 'parts.example.com',
        origin: 'https://parts.example.com',
      },
      payload: { name: '10k 0603', category: '电阻', qty: 10 },
    });
    expect(okRes.statusCode).toBe(201);

    // 5 failed logins trigger 429 lockout
    for (let i = 1; i <= 4; i++) {
      const fail = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'admin', password: 'WrongPassword!' },
      });
      expect(fail.statusCode).toBe(401);
    }
    const locked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'WrongPassword!' },
    });
    expect(locked.statusCode).toBe(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);

    // Even correct password is blocked while IP is locked
    const stillLocked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'StrongPassword123!' },
    });
    expect(stillLocked.statusCode).toBe(429);
  });

  it('supports TOTP 2FA, anti-replay, one-time recovery codes, and session revocation on password change', async () => {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { username: 'admin', password: 'StrongPassword123!' },
    });
    const cookie1 = extractCookie(setup);

    // Start TOTP setup
    const totpStart = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/setup',
      headers: { cookie: cookie1 },
    });
    expect(totpStart.statusCode).toBe(200);
    const { secret, otpauthUri } = totpStart.json();
    expect(otpauthUri).toContain('otpauth://totp/PartDesk%3Aadmin');

    // Enable TOTP with real code
    const code1 = generateTotpCode(secret);
    const totpEnable = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enable',
      headers: { cookie: cookie1 },
      payload: { password: 'StrongPassword123!', code: code1 },
    });
    expect(totpEnable.statusCode).toBe(200);
    const recoveryCodes: string[] = totpEnable.json().recoveryCodes;
    expect(recoveryCodes).toHaveLength(8);

    // Login without TOTP code prompts for 2FA without setting cookie
    const step1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'StrongPassword123!' },
    });
    expect(step1.statusCode).toBe(200);
    expect(step1.json()).toEqual({ authenticated: false, requiresTotp: true });
    expect(step1.headers['set-cookie']).toBeUndefined();

    // Replaying the exact same TOTP code used during enable must fail
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'StrongPassword123!', totpCode: code1 },
    });
    expect(replay.statusCode).toBe(401);

    // Login using a one-time recovery code succeeds once
    const recLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'StrongPassword123!', totpCode: recoveryCodes[0] },
    });
    expect(recLogin.statusCode).toBe(200);
    const cookie2 = extractCookie(recLogin);
    expect(cookie2).toContain('partdesk_sid=');

    // Reusing the same recovery code fails
    const recReuse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'StrongPassword123!', totpCode: recoveryCodes[0] },
    });
    expect(recReuse.statusCode).toBe(401);

    // Changing password via session 1 revokes session 2
    const passChange = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers: { cookie: cookie1 },
      payload: { currentPassword: 'StrongPassword123!', newPassword: 'NewStrongPassword456!' },
    });
    expect(passChange.statusCode).toBe(200);
    expect(passChange.json().revokedOthers).toBe(1);

    // Session 2 is now dead; Session 1 still works
    const check2 = await app.inject({ method: 'GET', url: '/api/v1/parts', headers: { cookie: cookie2 } });
    expect(check2.statusCode).toBe(401);
    const check1 = await app.inject({ method: 'GET', url: '/api/v1/parts', headers: { cookie: cookie1 } });
    expect(check1.statusCode).toBe(200);
  });

  it('enforces least-privilege API Token scopes (read / mcp / admin) and masks RTSP credentials', async () => {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { username: 'admin', password: 'StrongPassword123!' },
    });
    const cookie = extractCookie(setup);

    // Create MCP token
    const mcpTokRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/tokens',
      headers: { cookie },
      payload: { name: 'Antigravity MCP', scope: 'mcp' },
    });
    expect(mcpTokRes.statusCode).toBe(201);
    const mcpToken: string = mcpTokRes.json().token;
    const mcpTokenId: string = mcpTokRes.json().item.id;
    expect(mcpToken.startsWith('pd_')).toBe(true);

    // MCP token can call /mcp and /api/v1/agent/catalog
    const mcpInit = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(mcpInit.statusCode).toBe(200);

    const agentCat = await app.inject({
      method: 'GET',
      url: '/api/v1/agent/catalog',
      headers: { authorization: `Bearer ${mcpToken}` },
    });
    expect(agentCat.statusCode).toBe(200);

    // MCP token CANNOT touch settings, backup, auth, or create parts
    for (const [method, url] of [
      ['GET', '/api/v1/settings'],
      ['GET', '/api/v1/system/backup/db'],
      ['POST', '/api/v1/parts'],
      ['GET', '/api/v1/auth/tokens'],
    ] as const) {
      const denied = await app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${mcpToken}` },
      });
      expect(denied.statusCode).toBe(403);
    }

    // Create Read-Only token
    const readTokRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/tokens',
      headers: { cookie },
      payload: { name: 'Dashboard Read', scope: 'read' },
    });
    const readToken: string = readTokRes.json().token;
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/parts',
          headers: { authorization: `Bearer ${readToken}` },
        })
      ).statusCode
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/mcp',
          headers: { authorization: `Bearer ${readToken}` },
          payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        })
      ).statusCode
    ).toBe(403);

    // Revoking MCP token immediately invalidates it
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/tokens/${mcpTokenId}`,
      headers: { cookie },
    });
    const afterRevoke = await app.inject({
      method: 'GET',
      url: '/api/v1/agent/catalog',
      headers: { authorization: `Bearer ${mcpToken}` },
    });
    expect(afterRevoke.statusCode).toBe(401);

    // RTSP password masking & preservation on subsequent saves
    const saveRtsp = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { cookie },
      payload: { rtspEnabled: true, rtspUrl: 'rtsp://camuser:SecretCam99@192.168.1.20:554/h264' },
    });
    expect(saveRtsp.statusCode).toBe(200);
    expect(saveRtsp.json().settings.rtspUrl).toBe('rtsp://camuser:****@192.168.1.20:554/h264');
    expect(getRawRtspUrl(ctx)).toBe('rtsp://camuser:SecretCam99@192.168.1.20:554/h264');

    // Re-saving the masked URL preserves the underlying secret password
    const resave = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: { cookie },
      payload: { rtspUrl: 'rtsp://camuser:****@192.168.1.20:554/h264' },
    });
    expect(resave.statusCode).toBe(200);
    expect(getRawRtspUrl(ctx)).toBe('rtsp://camuser:SecretCam99@192.168.1.20:554/h264');
  });
});
