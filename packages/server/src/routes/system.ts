import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SystemStatsDTO } from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import { bomMatchMappings, bomProjects, containers, parts } from '../db/schema.js';

export function registerSystemRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/v1/system/stats', async (): Promise<SystemStatsDTO> => {
    const allContainers = ctx.db.select().from(containers).all();
    const inboxIds = new Set(allContainers.filter((c) => c.isInbox === 1).map((c) => c.id));
    const allParts = ctx.db.select().from(parts).all();

    const totalParts = allParts.length;
    const unsortedParts = allParts.filter((p) => !p.containerId || inboxIds.has(p.containerId)).length;
    const restockCount = allParts.filter((p) => p.restockFlag === 1 || p.qty <= p.minQty).length;
    const activeBomProjects = ctx.db
      .select()
      .from(bomProjects)
      .all()
      .filter((b) => b.archived === 0).length;
    const totalValue = allParts.reduce((sum, p) => sum + p.qty * (p.unitPrice || 0), 0);
    const organizedPct =
      totalParts === 0 ? 100 : Math.round(((totalParts - unsortedParts) / totalParts) * 100);

    return {
      totalParts,
      unsortedParts,
      restockCount,
      activeBomProjects,
      totalValue: Number(totalValue.toFixed(2)),
      organizedPct,
    };
  });

  // Download consistent SQLite DB snapshot
  app.get('/api/v1/system/backup/db', async (_req, reply) => {
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const tmpFile = path.join(os.tmpdir(), `partdesk-backup-${stamp}-${Date.now()}.db`);
    ctx.sqlite.exec(`VACUUM INTO '${tmpFile.replace(/'/g, "''")}'`);
    const buf = fs.readFileSync(tmpFile);
    fs.unlinkSync(tmpFile);

    reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="partdesk-backup-${stamp}.db"`)
      .send(buf);
  });

  // Export readable JSON backup
  app.get('/api/v1/system/backup/json', async (_req, reply) => {
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const payload = {
      version: 1,
      exportedAt: Date.now(),
      containers: ctx.db.select().from(containers).all(),
      parts: ctx.db.select().from(parts).all(),
      bomMatchMappings: ctx.db.select().from(bomMatchMappings).all(),
    };
    reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="partdesk-backup-${stamp}.json"`)
      .send(JSON.stringify(payload, null, 2));
  });

  // Restore from JSON backup
  app.post('/api/v1/system/restore/json', async (req, reply) => {
    const schema = z.object({
      mode: z.enum(['merge', 'replace']).default('merge'),
      containers: z.array(z.any()).default([]),
      parts: z.array(z.any()).default([]),
      bomMatchMappings: z.array(z.any()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'INVALID_BACKUP', message: '备份 JSON 格式无效' } });
    }

    const d = parsed.data;
    const tx = ctx.sqlite.transaction(() => {
      if (d.mode === 'replace') {
        ctx.db.delete(bomMatchMappings).run();
        ctx.db.delete(parts).run();
        ctx.db.delete(containers).run();
      }
      for (const c of d.containers) {
        ctx.db.insert(containers).values(c).onConflictDoNothing().run();
      }
      for (const p of d.parts) {
        ctx.db.insert(parts).values(p).onConflictDoNothing().run();
      }
      for (const m of d.bomMatchMappings) {
        ctx.db.insert(bomMatchMappings).values(m).onConflictDoNothing().run();
      }
    });
    tx();

    return {
      restored: true,
      containers: d.containers.length,
      parts: d.parts.length,
      mappings: d.bomMatchMappings.length,
    };
  });
}
