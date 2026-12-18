import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import type { DbContext } from '../db/index.js';
import { containers, parts, stockLogs } from '../db/schema.js';
import { buildPartDto } from './parts.js';

export function registerRestockRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/v1/restock', async () => {
    const allContainers = ctx.db.select().from(containers).all();
    const containerMap = new Map(allContainers.map((c) => [c.id, c.name]));

    const items = ctx.db
      .select()
      .from(parts)
      .all()
      .filter((p) => p.restockFlag === 1 || p.qty <= p.minQty)
      .sort((a, b) => a.qty - b.qty)
      .map((p) => buildPartDto(p, containerMap));

    return { items, total: items.length };
  });

  app.post('/api/v1/restock/:partId/arrive', async (req, reply) => {
    const { partId } = req.params as { partId: string };
    const existing = ctx.db.select().from(parts).where(eq(parts.id, partId)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }
    const schema = z.object({ addQty: z.coerce.number().int().min(1).default(50) });
    const parsed = schema.safeParse(req.body ?? {});
    const addQty = parsed.success ? parsed.data.addQty : 50;

    const nextQty = existing.qty + addQty;
    const now = Date.now();

    const tx = ctx.sqlite.transaction(() => {
      ctx.db
        .update(parts)
        .set({ qty: nextQty, restockFlag: 0, inCart: 0, updatedAt: now })
        .where(eq(parts.id, partId))
        .run();
      ctx.db
        .insert(stockLogs)
        .values({
          id: `log_${nanoid(10)}`,
          partId,
          delta: addQty,
          qtyAfter: nextQty,
          reason: 'restock',
          refId: '',
          createdAt: now,
        })
        .run();
    });
    tx();

    return { id: partId, qty: nextQty, added: addQty };
  });

  // Toggle "in cart" (已加购) state for a restock item
  app.patch('/api/v1/restock/:partId/cart', async (req, reply) => {
    const { partId } = req.params as { partId: string };
    const existing = ctx.db.select().from(parts).where(eq(parts.id, partId)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }
    const schema = z.object({ inCart: z.boolean() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '参数错误' } });
    }
    ctx.db
      .update(parts)
      .set({ inCart: parsed.data.inCart ? 1 : 0, updatedAt: Date.now() })
      .where(eq(parts.id, partId))
      .run();
    return { id: partId, inCart: parsed.data.inCart };
  });

  // Clear all "in cart" flags on restock items
  app.post('/api/v1/restock/cart/clear', async () => {
    ctx.db.update(parts).set({ inCart: 0 }).where(eq(parts.inCart, 1)).run();
    return { cleared: true };
  });
}
