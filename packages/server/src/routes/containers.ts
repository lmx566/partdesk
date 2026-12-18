import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import type { ContainerDTO } from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import { containers, parts } from '../db/schema.js';
import { buildPartDto } from './parts.js';

const createContainerSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['free', 'grid']).default('free'),
  rows: z.coerce.number().int().min(1).max(20).nullable().optional(),
  cols: z.coerce.number().int().min(1).max(20).nullable().optional(),
  labelPrefix: z.string().default(''),
  isInbox: z.boolean().default(false),
});

const updateContainerSchema = createContainerSchema.partial().extend({
  sortOrder: z.coerce.number().int().optional(),
});

const migrateSchema = z.object({
  moves: z
    .array(
      z.object({
        partId: z.string().min(1),
        containerId: z.string().nullable(),
        slotCode: z.string().default(''),
      })
    )
    .min(1),
});

export function registerContainersRoutes(app: FastifyInstance, ctx: DbContext) {
  // List all containers with occupancy counts
  app.get('/api/v1/containers', async () => {
    const allContainers = ctx.db
      .select()
      .from(containers)
      .orderBy(asc(containers.sortOrder), asc(containers.createdAt))
      .all();
    const allParts = ctx.db.select().from(parts).all();

    const items: ContainerDTO[] = allContainers.map((c) => {
      const cParts = allParts.filter((p) => p.containerId === c.id);
      const uniqueSlots = new Set(cParts.map((p) => p.slotCode).filter(Boolean));
      return {
        id: c.id,
        name: c.name,
        type: c.type as 'free' | 'grid',
        rows: c.rows,
        cols: c.cols,
        labelPrefix: c.labelPrefix,
        isInbox: Boolean(c.isInbox),
        sortOrder: c.sortOrder,
        partCount: cParts.length,
        occupiedSlots: uniqueSlots.size,
        createdAt: c.createdAt,
      };
    });

    return { items };
  });

  // Create container
  app.post('/api/v1/containers', async (req, reply) => {
    const parsed = createContainerSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '容器参数错误' } });
    }
    const d = parsed.data;
    const id = `ctn_${nanoid(8)}`;
    const now = Date.now();
    const existingCount = ctx.db.select().from(containers).all().length;

    ctx.db
      .insert(containers)
      .values({
        id,
        name: d.name.trim(),
        type: d.type,
        rows: d.type === 'grid' ? d.rows ?? 3 : null,
        cols: d.type === 'grid' ? d.cols ?? 4 : null,
        labelPrefix: d.labelPrefix.trim(),
        isInbox: d.isInbox ? 1 : 0,
        sortOrder: existingCount,
        createdAt: now,
      })
      .run();

    const created = ctx.db.select().from(containers).where(eq(containers.id, id)).get()!;
    return reply.code(201).send({
      id: created.id,
      name: created.name,
      type: created.type,
      rows: created.rows,
      cols: created.cols,
      labelPrefix: created.labelPrefix,
      isInbox: Boolean(created.isInbox),
      sortOrder: created.sortOrder,
      partCount: 0,
      occupiedSlots: 0,
      createdAt: created.createdAt,
    });
  });

  // Update container
  app.patch('/api/v1/containers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = ctx.db.select().from(containers).where(eq(containers.id, id)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '容器不存在' } });
    }
    const parsed = updateContainerSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '参数错误' } });
    }
    const d = parsed.data;
    const nextType = d.type ?? existing.type;
    const now = Date.now();

    const tx = ctx.sqlite.transaction(() => {
      // Ensure at most one default inbox container when setting isInbox = true
      if (d.isInbox === true) {
        ctx.db.update(containers).set({ isInbox: 0 }).run();
      }
      ctx.db
        .update(containers)
        .set({
          name: d.name !== undefined ? d.name.trim() : existing.name,
          type: nextType,
          rows: nextType === 'grid' ? (d.rows ?? existing.rows ?? 3) : null,
          cols: nextType === 'grid' ? (d.cols ?? existing.cols ?? 4) : null,
          labelPrefix: d.labelPrefix !== undefined ? d.labelPrefix.trim() : existing.labelPrefix,
          isInbox: d.isInbox !== undefined ? (d.isInbox ? 1 : 0) : existing.isInbox,
          sortOrder: d.sortOrder ?? existing.sortOrder,
        })
        .where(eq(containers.id, id))
        .run();

      // Clear slot codes if switching from grid box to free box
      if (existing.type === 'grid' && nextType === 'free') {
        ctx.db
          .update(parts)
          .set({ slotCode: '', updatedAt: now })
          .where(eq(parts.containerId, id))
          .run();
      }
    });
    tx();

    const updated = ctx.db.select().from(containers).where(eq(containers.id, id)).get()!;
    const cParts = ctx.db.select().from(parts).where(eq(parts.containerId, id)).all();
    const uniqueSlots = new Set(cParts.map((p) => p.slotCode).filter(Boolean));
    return {
      id: updated.id,
      name: updated.name,
      type: updated.type as 'free' | 'grid',
      rows: updated.rows,
      cols: updated.cols,
      labelPrefix: updated.labelPrefix,
      isInbox: Boolean(updated.isInbox),
      sortOrder: updated.sortOrder,
      partCount: cParts.length,
      occupiedSlots: uniqueSlots.size,
      createdAt: updated.createdAt,
    };
  });

  // Reorder containers
  app.post('/api/v1/containers/reorder', async (req, reply) => {
    const schema = z.object({ ids: z.array(z.string().min(1)).min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '排序参数错误' } });
    }
    const tx = ctx.sqlite.transaction(() => {
      parsed.data.ids.forEach((cid, idx) => {
        ctx.db.update(containers).set({ sortOrder: idx }).where(eq(containers.id, cid)).run();
      });
    });
    tx();
    return { reordered: parsed.data.ids.length };
  });

  // Delete container (moves orphaned parts back to inbox if available)
  app.delete('/api/v1/containers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = ctx.db.select().from(containers).where(eq(containers.id, id)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '容器不存在' } });
    }
    const inbox = ctx.db.select().from(containers).where(eq(containers.isInbox, 1)).get();
    const fallbackId = inbox && inbox.id !== id ? inbox.id : null;

    const tx = ctx.sqlite.transaction(() => {
      ctx.db
        .update(parts)
        .set({ containerId: fallbackId, slotCode: '', updatedAt: Date.now() })
        .where(eq(parts.containerId, id))
        .run();
      ctx.db.delete(containers).where(eq(containers.id, id)).run();
    });
    tx();

    return { deleted: true, id };
  });

  // Get parts inside a container
  app.get('/api/v1/containers/:id/slots', async (req, reply) => {
    const { id } = req.params as { id: string };
    const container = ctx.db.select().from(containers).where(eq(containers.id, id)).get();
    if (!container) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '容器不存在' } });
    }
    const containerMap = new Map([[container.id, container.name]]);
    const cParts = ctx.db
      .select()
      .from(parts)
      .where(eq(parts.containerId, id))
      .all()
      .map((p) => buildPartDto(p, containerMap));

    return {
      container: {
        ...container,
        isInbox: Boolean(container.isInbox),
      },
      items: cParts,
    };
  });

  // Migrate parts (express box -> 3D printed grid box)
  app.post('/api/v1/containers/migrate', async (req, reply) => {
    const parsed = migrateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '迁移参数错误' } });
    }
    const now = Date.now();
    const tx = ctx.sqlite.transaction(() => {
      for (const m of parsed.data.moves) {
        ctx.db
          .update(parts)
          .set({
            containerId: m.containerId,
            slotCode: m.slotCode.trim().toUpperCase(),
            updatedAt: now,
          })
          .where(eq(parts.id, m.partId))
          .run();
      }
    });
    tx();

    return { moved: parsed.data.moves.length };
  });
}
