import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { eq, desc, inArray } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  normalizeEngineeringValue,
  normalizePackage,
  detectEquivQuery,
  parsePartTitle,
  parseMultiLineTitles,
  valuesEqual,
  type PartDTO,
  type PartAttachmentDTO,
  type PinoutItem,
  type ValueUnit,
} from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import { containers, partAttachments, parts, stockLogs } from '../db/schema.js';
import { getSettings } from '../services/settings.js';

const pinoutSchema = z.object({
  pin: z.string(),
  name: z.string(),
  desc: z.string().default(''),
});

const createPartSchema = z.object({
  name: z.string().min(1),
  category: z.string().default('其他'),
  valueRaw: z.string().default(''),
  pkgRaw: z.string().default(''),
  qty: z.coerce.number().int().min(0).default(1),
  minQty: z.coerce.number().int().min(0).optional(),
  stockMode: z.enum(['exact', 'fuzzy']).default('exact'),
  unitPrice: z.coerce.number().min(0).default(0),
  channel: z.string().optional(),
  lcscCode: z.string().default(''),
  datasheetUrl: z.string().default(''),
  containerId: z.string().nullable().optional(),
  slotCode: z.string().default(''),
  restockFlag: z.boolean().default(false),
  note: z.string().default(''),
  aliases: z.array(z.string()).default([]),
  pinout: z.array(pinoutSchema).default([]),
});

const updatePartSchema = createPartSchema.partial();

const stockAdjustSchema = z.object({
  delta: z.coerce.number().int().optional(),
  qty: z.coerce.number().int().min(0).optional(),
  reason: z.enum(['manual', 'restock', 'bom_deduct', 'bom_revert']).default('manual'),
});

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function buildPartDto(
  row: typeof parts.$inferSelect,
  containerMap: Map<string, string>,
  attachments?: PartAttachmentDTO[],
  thumbUrl?: string
): PartDTO {
  const resolvedThumb =
    thumbUrl ??
    attachments?.find((a) => a.mimeType.startsWith('image/'))?.url;
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    valueRaw: row.valueRaw,
    valueNorm: row.valueNorm,
    valueUnit: row.valueUnit as ValueUnit,
    pkgRaw: row.pkgRaw,
    pkgNorm: row.pkgNorm,
    qty: row.qty,
    minQty: row.minQty,
    stockMode: row.stockMode as 'exact' | 'fuzzy',
    unitPrice: row.unitPrice,
    channel: row.channel,
    lcscCode: row.lcscCode,
    datasheetUrl: row.datasheetUrl,
    containerId: row.containerId,
    containerName: row.containerId ? containerMap.get(row.containerId) || '未分配' : '未分配',
    slotCode: row.slotCode,
    restockFlag: Boolean(row.restockFlag),
    inCart: Boolean(row.inCart),
    note: row.note,
    aliases: safeJsonParse<string[]>(row.aliasesJson, []),
    pinout: safeJsonParse<PinoutItem[]>(row.pinoutJson, []),
    ...(resolvedThumb ? { thumbUrl: resolvedThumb } : {}),
    ...(attachments ? { attachments } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function preparePartNormalization(input: {
  name: string;
  category: string;
  valueRaw: string;
  pkgRaw: string;
  aliases: string[];
}) {
  const normVal = normalizeEngineeringValue(input.valueRaw || input.name, input.category);
  const pkgNorm = normalizePackage(input.pkgRaw);
  const mergedAliases = Array.from(
    new Set([...input.aliases.map((a) => a.toLowerCase()), ...normVal.aliases])
  );
  return {
    valueNorm: normVal.valueNorm,
    valueUnit: normVal.valueUnit,
    pkgNorm,
    aliasesJson: JSON.stringify(mergedAliases),
  };
}

function findNextFreeSlot(ctx: DbContext, containerId: string): string {
  const c = ctx.db.select().from(containers).where(eq(containers.id, containerId)).get();
  if (!c || c.type !== 'grid' || !c.rows || !c.cols) return '';
  const occupied = new Set(
    ctx.db
      .select({ slotCode: parts.slotCode })
      .from(parts)
      .where(eq(parts.containerId, containerId))
      .all()
      .map((r) => r.slotCode)
  );
  for (let r = 0; r < c.rows; r++) {
    const rowLetter = String.fromCharCode(65 + r);
    for (let col = 1; col <= c.cols; col++) {
      const code = `${rowLetter}${col}`;
      if (!occupied.has(code)) return code;
    }
  }
  return '';
}

export function registerPartsRoutes(app: FastifyInstance, ctx: DbContext) {
  // List & search parts (supports optional ?page=1&pageSize=30 server-side pagination)
  app.get('/api/v1/parts', async (req) => {
    const query = req.query as {
      q?: string;
      category?: string;
      lowStock?: string;
      containerId?: string;
      page?: string;
      pageSize?: string;
    };

    const allContainers = ctx.db.select().from(containers).all();
    const containerMap = new Map(allContainers.map((c) => [c.id, c.name]));

    let rows = ctx.db.select().from(parts).orderBy(desc(parts.updatedAt)).all();

    if (query.category && query.category !== '全部') {
      rows = rows.filter((r) => r.category === query.category);
    }
    if (query.lowStock === 'true') {
      rows = rows.filter((r) => r.qty <= r.minQty || Boolean(r.restockFlag));
    }
    if (query.containerId) {
      rows = rows.filter((r) => r.containerId === query.containerId);
    }

    const rawQ = (query.q || '').trim();
    const equiv = rawQ ? detectEquivQuery(rawQ) : null;

    if (rawQ) {
      const tokens = rawQ.toLowerCase().split(/\s+/).filter(Boolean);
      rows = rows.filter((row) => {
        const aliases = safeJsonParse<string[]>(row.aliasesJson, []);
        const cName = row.containerId ? containerMap.get(row.containerId) || '' : '';
        const haystack = [
          row.name,
          row.category,
          row.valueRaw,
          row.pkgRaw,
          row.pkgNorm,
          row.channel,
          row.lcscCode,
          row.note,
          cName,
          row.slotCode,
          ...aliases,
        ]
          .join(' ')
          .toLowerCase();

        return tokens.every((tok) => {
          if (haystack.includes(tok)) return true;
          const tokNorm = normalizeEngineeringValue(tok);
          if (
            tokNorm.valueNorm !== null &&
            valuesEqual(row.valueNorm, row.valueUnit as ValueUnit, tokNorm.valueNorm, tokNorm.valueUnit)
          ) {
            return true;
          }
          const tokPkg = normalizePackage(tok);
          if (tokPkg && row.pkgNorm && row.pkgNorm === tokPkg) {
            return true;
          }
          return false;
        });
      });
    }

    const total = rows.length;
    const rawPage = query.page ? parseInt(query.page, 10) : NaN;
    const rawPageSize = query.pageSize ? parseInt(query.pageSize, 10) : NaN;
    const isPaged = Number.isFinite(rawPage) && rawPage >= 1;
    const pageSize = isPaged
      ? Math.min(200, Math.max(1, Number.isFinite(rawPageSize) ? rawPageSize : 30))
      : total || 1;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = isPaged ? Math.min(totalPages, Math.max(1, rawPage)) : 1;

    const slicedRows = isPaged ? rows.slice((page - 1) * pageSize, page * pageSize) : rows;
    const pagePartIds = new Set(slicedRows.map((r) => r.id));

    const allAtts = ctx.db.select().from(partAttachments).orderBy(desc(partAttachments.createdAt)).all();
    const thumbMap = new Map<string, string>();
    for (const a of allAtts) {
      if (pagePartIds.has(a.partId) && a.mimeType.startsWith('image/') && !thumbMap.has(a.partId)) {
        thumbMap.set(a.partId, `/uploads/${a.storagePath}`);
      }
    }

    const items = slicedRows.map((r) => buildPartDto(r, containerMap, undefined, thumbMap.get(r.id)));
    return {
      items,
      total,
      page,
      pageSize: isPaged ? pageSize : total,
      totalPages,
      equivHint: equiv ? equiv.hint : null,
    };
  });

  // Get single part with attachments and recent stock logs
  app.get('/api/v1/parts/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.db.select().from(parts).where(eq(parts.id, id)).get();
    if (!row) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }
    const allContainers = ctx.db.select().from(containers).all();
    const containerMap = new Map(allContainers.map((c) => [c.id, c.name]));

    const atts = ctx.db
      .select()
      .from(partAttachments)
      .where(eq(partAttachments.partId, id))
      .orderBy(desc(partAttachments.createdAt))
      .all()
      .map((a) => ({
        id: a.id,
        partId: a.partId,
        kind: a.kind as 'photo' | 'pinout' | 'datasheet',
        filename: a.filename,
        mimeType: a.mimeType,
        url: `/uploads/${a.storagePath}`,
        createdAt: a.createdAt,
      }));

    const logs = ctx.db
      .select()
      .from(stockLogs)
      .where(eq(stockLogs.partId, id))
      .orderBy(desc(stockLogs.createdAt))
      .limit(15)
      .all();

    return {
      ...buildPartDto(row, containerMap, atts),
      logs,
    };
  });

  // Create part
  app.post('/api/v1/parts', async (req, reply) => {
    const parsed = createPartSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: '参数校验失败', details: parsed.error.flatten() },
      });
    }
    const d = parsed.data;
    const settings = getSettings(ctx);
    const now = Date.now();
    const id = `prt_${nanoid(10)}`;

    // Default to settings.defaultContainerId or inbox container if containerId omitted
    let containerId = d.containerId ?? null;
    if (d.containerId === undefined) {
      const preferred = settings.defaultContainerId
        ? ctx.db.select().from(containers).where(eq(containers.id, settings.defaultContainerId)).get()
        : null;
      const inbox = preferred || ctx.db.select().from(containers).where(eq(containers.isInbox, 1)).get();
      containerId = inbox ? inbox.id : null;
    }

    let slotCode = d.slotCode.trim().toUpperCase();
    if (containerId && !slotCode) {
      const c = ctx.db.select().from(containers).where(eq(containers.id, containerId)).get();
      if (c && c.type === 'grid') {
        slotCode = findNextFreeSlot(ctx, containerId);
      }
    }

    const norm = preparePartNormalization({
      name: d.name,
      category: d.category,
      valueRaw: d.valueRaw,
      pkgRaw: d.pkgRaw,
      aliases: d.aliases,
    });

    ctx.db
      .insert(parts)
      .values({
        id,
        name: d.name.trim(),
        category: d.category,
        valueRaw: d.valueRaw.trim(),
        valueNorm: norm.valueNorm,
        valueUnit: norm.valueUnit,
        pkgRaw: d.pkgRaw.trim(),
        pkgNorm: norm.pkgNorm,
        qty: d.qty,
        minQty: d.minQty ?? settings.defaultMinQty,
        stockMode: d.stockMode,
        unitPrice: d.unitPrice,
        channel: d.channel ?? settings.defaultChannel,
        lcscCode: d.lcscCode.trim().toUpperCase(),
        datasheetUrl: d.datasheetUrl.trim(),
        containerId,
        slotCode,
        restockFlag: d.restockFlag ? 1 : 0,
        note: d.note,
        aliasesJson: norm.aliasesJson,
        pinoutJson: JSON.stringify(d.pinout),
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const created = ctx.db.select().from(parts).where(eq(parts.id, id)).get()!;
    const containerMap = new Map(ctx.db.select().from(containers).all().map((c) => [c.id, c.name]));
    return reply.code(201).send(buildPartDto(created, containerMap));
  });

  // Batch create parts
  app.post('/api/v1/parts/batch', async (req, reply) => {
    const schema = z.object({
      items: z.array(createPartSchema).min(1).max(200),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: '批量参数错误', details: parsed.error.flatten() },
      });
    }

    const settings = getSettings(ctx);
    const inbox = ctx.db.select().from(containers).where(eq(containers.isInbox, 1)).get();
    const now = Date.now();
    const insertedIds: string[] = [];

    const tx = ctx.sqlite.transaction(() => {
      for (const d of parsed.data.items) {
        const id = `prt_${nanoid(10)}`;
        const containerId = d.containerId !== undefined ? d.containerId : inbox?.id ?? null;
        const norm = preparePartNormalization({
          name: d.name,
          category: d.category,
          valueRaw: d.valueRaw,
          pkgRaw: d.pkgRaw,
          aliases: d.aliases,
        });
        ctx.db
          .insert(parts)
          .values({
            id,
            name: d.name.trim(),
            category: d.category,
            valueRaw: d.valueRaw.trim(),
            valueNorm: norm.valueNorm,
            valueUnit: norm.valueUnit,
            pkgRaw: d.pkgRaw.trim(),
            pkgNorm: norm.pkgNorm,
            qty: d.qty,
            minQty: d.minQty ?? settings.defaultMinQty,
            stockMode: d.stockMode,
            unitPrice: d.unitPrice,
            channel: d.channel ?? settings.defaultChannel,
            lcscCode: d.lcscCode.trim().toUpperCase(),
            datasheetUrl: d.datasheetUrl.trim(),
            containerId,
            slotCode: d.slotCode.trim().toUpperCase(),
            restockFlag: d.restockFlag ? 1 : 0,
            note: d.note,
            aliasesJson: norm.aliasesJson,
            pinoutJson: JSON.stringify(d.pinout),
            createdAt: now,
            updatedAt: now,
          })
          .run();
        insertedIds.push(id);
      }
    });
    tx();

    return reply.code(201).send({ created: insertedIds.length, ids: insertedIds });
  });

  // Batch action on selected parts (move / restock / unrestock / delete)
  app.post('/api/v1/parts/batch-action', async (req, reply) => {
    const schema = z.object({
      ids: z.array(z.string().min(1)).min(1),
      action: z.enum(['move', 'restock', 'unrestock', 'delete']),
      containerId: z.string().nullable().optional(),
      slotCode: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '批量操作参数无效' } });
    }
    const { ids, action, containerId, slotCode } = parsed.data;
    const now = Date.now();

    if (action === 'delete') {
      const atts = ctx.db
        .select()
        .from(partAttachments)
        .where(inArray(partAttachments.partId, ids))
        .all();
      ctx.db.delete(parts).where(inArray(parts.id, ids)).run();
      for (const att of atts) {
        const fullPath = path.join(ctx.uploadsDir, att.storagePath);
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      }
      return { affected: ids.length, action };
    }

    if (action === 'restock' || action === 'unrestock') {
      ctx.db
        .update(parts)
        .set({ restockFlag: action === 'restock' ? 1 : 0, updatedAt: now })
        .where(inArray(parts.id, ids))
        .run();
      return { affected: ids.length, action };
    }

    if (action === 'move') {
      ctx.db
        .update(parts)
        .set({
          containerId: containerId ?? null,
          slotCode: (slotCode || '').trim().toUpperCase(),
          updatedAt: now,
        })
        .where(inArray(parts.id, ids))
        .run();
      return { affected: ids.length, action };
    }

    return { affected: 0, action };
  });

  // Update part
  app.patch('/api/v1/parts/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = ctx.db.select().from(parts).where(eq(parts.id, id)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }
    const parsed = updatePartSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: '更新参数错误', details: parsed.error.flatten() },
      });
    }
    const d = parsed.data;
    const nextName = d.name !== undefined ? d.name.trim() : existing.name;
    const nextCat = d.category ?? existing.category;
    const nextValRaw = d.valueRaw !== undefined ? d.valueRaw.trim() : existing.valueRaw;
    const nextPkgRaw = d.pkgRaw !== undefined ? d.pkgRaw.trim() : existing.pkgRaw;
    const nextAliases = d.aliases ?? safeJsonParse<string[]>(existing.aliasesJson, []);

    const norm = preparePartNormalization({
      name: nextName,
      category: nextCat,
      valueRaw: nextValRaw,
      pkgRaw: nextPkgRaw,
      aliases: nextAliases,
    });

    const now = Date.now();
    ctx.db
      .update(parts)
      .set({
        name: nextName,
        category: nextCat,
        valueRaw: nextValRaw,
        valueNorm: norm.valueNorm,
        valueUnit: norm.valueUnit,
        pkgRaw: nextPkgRaw,
        pkgNorm: norm.pkgNorm,
        qty: d.qty ?? existing.qty,
        minQty: d.minQty ?? existing.minQty,
        stockMode: d.stockMode ?? existing.stockMode,
        unitPrice: d.unitPrice ?? existing.unitPrice,
        channel: d.channel ?? existing.channel,
        lcscCode: d.lcscCode !== undefined ? d.lcscCode.trim().toUpperCase() : existing.lcscCode,
        datasheetUrl: d.datasheetUrl !== undefined ? d.datasheetUrl.trim() : existing.datasheetUrl,
        containerId: d.containerId !== undefined ? d.containerId : existing.containerId,
        slotCode: d.slotCode !== undefined ? d.slotCode.trim().toUpperCase() : existing.slotCode,
        restockFlag: d.restockFlag !== undefined ? (d.restockFlag ? 1 : 0) : existing.restockFlag,
        note: d.note ?? existing.note,
        aliasesJson: norm.aliasesJson,
        pinoutJson: d.pinout !== undefined ? JSON.stringify(d.pinout) : existing.pinoutJson,
        updatedAt: now,
      })
      .where(eq(parts.id, id))
      .run();

    const updated = ctx.db.select().from(parts).where(eq(parts.id, id)).get()!;
    const containerMap = new Map(ctx.db.select().from(containers).all().map((c) => [c.id, c.name]));
    return buildPartDto(updated, containerMap);
  });

  // Quick stock adjustment
  app.patch('/api/v1/parts/:id/stock', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = ctx.db.select().from(parts).where(eq(parts.id, id)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }
    const parsed = stockAdjustSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '库存参数错误' } });
    }
    const d = parsed.data;
    const nextQty =
      d.qty !== undefined ? Math.max(0, d.qty) : Math.max(0, existing.qty + (d.delta ?? 0));
    const actualDelta = nextQty - existing.qty;
    const now = Date.now();

    const tx = ctx.sqlite.transaction(() => {
      ctx.db.update(parts).set({ qty: nextQty, updatedAt: now }).where(eq(parts.id, id)).run();
      if (actualDelta !== 0) {
        ctx.db
          .insert(stockLogs)
          .values({
            id: `log_${nanoid(10)}`,
            partId: id,
            delta: actualDelta,
            qtyAfter: nextQty,
            reason: d.reason,
            refId: '',
            createdAt: now,
          })
          .run();
      }
    });
    tx();

    return { id, qty: nextQty, delta: actualDelta, updatedAt: now };
  });

  // Delete part + physical attachments
  app.delete('/api/v1/parts/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = ctx.db.select().from(parts).where(eq(parts.id, id)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }
    const atts = ctx.db.select().from(partAttachments).where(eq(partAttachments.partId, id)).all();
    ctx.db.delete(parts).where(eq(parts.id, id)).run();
    for (const att of atts) {
      const fullPath = path.join(ctx.uploadsDir, att.storagePath);
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    }
    return { deleted: true, id };
  });

  // Parse messy title(s)
  app.post('/api/v1/parts/parse-title', async (req, reply) => {
    const schema = z.object({ text: z.string().min(1), multiline: z.boolean().default(false) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '请输入待解析文本' } });
    }
    if (parsed.data.multiline) {
      return { items: parseMultiLineTitles(parsed.data.text) };
    }
    return parsePartTitle(parsed.data.text);
  });

  // Upload attachment (photo / pinout / datasheet)
  app.post('/api/v1/parts/:id/attachments', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = ctx.db.select().from(parts).where(eq(parts.id, id)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }

    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: { code: 'NO_FILE', message: '未检测到上传文件' } });
    }

    const kindField = file.fields?.kind;
    const rawKind =
      kindField && 'value' in kindField && typeof kindField.value === 'string'
        ? kindField.value
        : 'photo';
    const kind = (['photo', 'pinout', 'datasheet'].includes(rawKind) ? rawKind : 'photo') as
      | 'photo'
      | 'pinout'
      | 'datasheet';

    const ext = path.extname(file.filename || '').slice(0, 10) || (file.mimetype === 'application/pdf' ? '.pdf' : '.png');
    const attId = `att_${nanoid(10)}`;
    const storageName = `${attId}${ext}`;
    const fullPath = path.join(ctx.uploadsDir, storageName);

    const buf = await file.toBuffer();
    fs.writeFileSync(fullPath, buf);

    const now = Date.now();
    ctx.db
      .insert(partAttachments)
      .values({
        id: attId,
        partId: id,
        kind,
        filename: file.filename || storageName,
        mimeType: file.mimetype || 'application/octet-stream',
        storagePath: storageName,
        createdAt: now,
      })
      .run();

    return reply.code(201).send({
      id: attId,
      partId: id,
      kind,
      filename: file.filename || storageName,
      mimeType: file.mimetype,
      url: `/uploads/${storageName}`,
      createdAt: now,
    });
  });

  // Delete attachment
  app.delete('/api/v1/parts/:id/attachments/:attId', async (req, reply) => {
    const { attId } = req.params as { id: string; attId: string };
    const att = ctx.db.select().from(partAttachments).where(eq(partAttachments.id, attId)).get();
    if (!att) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '附件不存在' } });
    }
    ctx.db.delete(partAttachments).where(eq(partAttachments.id, attId)).run();
    const fullPath = path.join(ctx.uploadsDir, att.storagePath);
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    return { deleted: true, id: attId };
  });
}
