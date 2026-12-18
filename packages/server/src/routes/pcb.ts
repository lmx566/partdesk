import fs from 'node:fs';
import path from 'node:path';
import type { ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  detectEquivQuery,
  parseComponentBarcode,
  valuesEqual,
  type BomPcbAssetDTO,
  type PcbModel3dOffset,
  type PcbPlacementDTO,
  type PcbSolderMaskColor,
  type ValueUnit,
} from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import { bomPcbAssets, bomProjects, parts } from '../db/schema.js';
import {
  classifyPcbFile,
  extract3dModelUpload,
  parseCplFile,
  parseGerberZip,
} from '../services/pcb-parser.js';
import { buildProjectDetail } from './bom.js';

const DEFAULT_OFFSET: PcbModel3dOffset = {
  dx: 0,
  dy: 0,
  dz: 0,
  rotX: 0,
  rotY: 0,
  rotZ: 0,
  scale: 1,
};

// In-memory SSE subscriber registry per BOM project for live phone-to-PC remote control
const sseClients = new Map<string, Set<ServerResponse>>();

function broadcastPcbEvent(projectId: string, event: Record<string, unknown>): number {
  const set = sseClients.get(projectId);
  if (!set || set.size === 0) return 0;
  const payload = `data: ${JSON.stringify({ ...event, ts: Date.now() })}\n\n`;
  let delivered = 0;
  for (const res of Array.from(set)) {
    try {
      if (!res.writableEnded) {
        res.write(payload);
        delivered++;
      } else {
        set.delete(res);
      }
    } catch {
      set.delete(res);
    }
  }
  return delivered;
}

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toAssetDto(row: typeof bomPcbAssets.$inferSelect): BomPcbAssetDTO {
  const rawOffset = safeJson<Partial<PcbModel3dOffset>>(row.model3dOffsetJson, {});
  return {
    projectId: row.projectId,
    boardWidth: row.boardWidth,
    boardHeight: row.boardHeight,
    boardMinX: row.boardMinX,
    boardMinY: row.boardMinY,
    thickness: row.thickness || 1.6,
    solderMask: (row.solderMask || 'green') as PcbSolderMaskColor,
    topSvgUrl: row.topSvgPath ? `/uploads/${row.topSvgPath}` : '',
    bottomSvgUrl: row.bottomSvgPath ? `/uploads/${row.bottomSvgPath}` : '',
    gerberFilename: row.gerberFilename,
    cplFilename: row.cplFilename,
    placements: safeJson<PcbPlacementDTO[]>(row.placementsJson, []),
    model3dUrl: row.model3dPath ? `/uploads/${row.model3dPath}` : '',
    model3dMtlUrl: row.model3dMtlPath ? `/uploads/${row.model3dMtlPath}` : '',
    model3dFormat: (row.model3dFormat || '') as '' | 'obj' | 'glb',
    model3dFilename: row.model3dFilename,
    model3dOffset: { ...DEFAULT_OFFSET, ...rawOffset },
    solderedDesignators: safeJson<string[]>(row.solderedJson, []),
    updatedAt: row.updatedAt,
  };
}

function ensureAssetRow(ctx: DbContext, projectId: string): typeof bomPcbAssets.$inferSelect {
  const existing = ctx.db
    .select()
    .from(bomPcbAssets)
    .where(eq(bomPcbAssets.projectId, projectId))
    .get();
  if (existing) return existing;

  const now = Date.now();
  ctx.db
    .insert(bomPcbAssets)
    .values({
      projectId,
      boardWidth: 0,
      boardHeight: 0,
      boardMinX: 0,
      boardMinY: 0,
      thickness: 1.6,
      solderMask: 'green',
      topSvgPath: '',
      bottomSvgPath: '',
      gerberFilename: '',
      cplFilename: '',
      placementsJson: '[]',
      model3dPath: '',
      model3dMtlPath: '',
      model3dFormat: '',
      model3dFilename: '',
      model3dOffsetJson: JSON.stringify(DEFAULT_OFFSET),
      solderedJson: '[]',
      updatedAt: now,
    })
    .run();

  return ctx.db
    .select()
    .from(bomPcbAssets)
    .where(eq(bomPcbAssets.projectId, projectId))
    .get()!;
}

function applyCplBuffer(ctx: DbContext, projectId: string, filename: string, buffer: Buffer) {
  const placements = parseCplFile(filename, buffer);
  if (placements.length === 0) {
    throw new Error('未能识别有效坐标行，请确认包含 Designator / Mid X / Mid Y 列');
  }

  const existing = ensureAssetRow(ctx, projectId);
  const now = Date.now();

  let boardMinX = existing.boardMinX;
  let boardMinY = existing.boardMinY;
  let boardWidth = existing.boardWidth;
  let boardHeight = existing.boardHeight;

  if (!existing.topSvgPath) {
    const xs = placements.map((p) => p.x);
    const ys = placements.map((p) => p.y);
    const pad = 6;
    const minX = Math.min(...xs) - pad;
    const maxX = Math.max(...xs) + pad;
    const minY = Math.min(...ys) - pad;
    const maxY = Math.max(...ys) + pad;
    boardMinX = Number(minX.toFixed(3));
    boardMinY = Number(minY.toFixed(3));
    boardWidth = Number(Math.max(20, maxX - minX).toFixed(3));
    boardHeight = Number(Math.max(20, maxY - minY).toFixed(3));
  }

  ctx.db
    .update(bomPcbAssets)
    .set({
      cplFilename: filename,
      placementsJson: JSON.stringify(placements),
      boardMinX,
      boardMinY,
      boardWidth,
      boardHeight,
      updatedAt: now,
    })
    .where(eq(bomPcbAssets.projectId, projectId))
    .run();

  const updated = ctx.db
    .select()
    .from(bomPcbAssets)
    .where(eq(bomPcbAssets.projectId, projectId))
    .get()!;
  return { asset: toAssetDto(updated), count: placements.length };
}

async function applyGerberBuffer(
  ctx: DbContext,
  projectId: string,
  filename: string,
  buffer: Buffer
) {
  const parsed = await parseGerberZip(buffer);
  const pcbDir = path.join(ctx.uploadsDir, 'pcb', projectId);
  fs.mkdirSync(pcbDir, { recursive: true });
  const ts = Date.now();
  const topName = `top_${ts}.svg`;
  const bottomName = `bottom_${ts}.svg`;

  const existing = ensureAssetRow(ctx, projectId);
  for (const oldRel of [existing.topSvgPath, existing.bottomSvgPath]) {
    if (oldRel) {
      const oldAbs = path.join(ctx.uploadsDir, oldRel);
      if (fs.existsSync(oldAbs)) {
        try {
          fs.unlinkSync(oldAbs);
        } catch {
          // ignore
        }
      }
    }
  }

  fs.writeFileSync(path.join(pcbDir, topName), parsed.topSvg, 'utf8');
  fs.writeFileSync(path.join(pcbDir, bottomName), parsed.bottomSvg, 'utf8');

  ctx.db
    .update(bomPcbAssets)
    .set({
      gerberFilename: filename,
      topSvgPath: `pcb/${projectId}/${topName}`,
      bottomSvgPath: `pcb/${projectId}/${bottomName}`,
      boardMinX: parsed.minX,
      boardMinY: parsed.minY,
      boardWidth: parsed.width,
      boardHeight: parsed.height,
      updatedAt: ts,
    })
    .where(eq(bomPcbAssets.projectId, projectId))
    .run();

  const updated = ctx.db
    .select()
    .from(bomPcbAssets)
    .where(eq(bomPcbAssets.projectId, projectId))
    .get()!;
  return { asset: toAssetDto(updated), layerCount: parsed.layerCount };
}

async function applyModel3dBuffer(
  ctx: DbContext,
  projectId: string,
  filename: string,
  buffer: Buffer
) {
  const modelDir = path.join(ctx.uploadsDir, 'pcb', projectId, 'model');
  const extracted = await extract3dModelUpload(
    filename,
    buffer,
    modelDir,
    `pcb/${projectId}/model`
  );

  ensureAssetRow(ctx, projectId);
  ctx.db
    .update(bomPcbAssets)
    .set({
      model3dPath: extracted.modelRelPath,
      model3dMtlPath: extracted.mtlRelPath,
      model3dFormat: extracted.format,
      model3dFilename: filename,
      model3dOffsetJson: JSON.stringify(DEFAULT_OFFSET),
      updatedAt: Date.now(),
    })
    .where(eq(bomPcbAssets.projectId, projectId))
    .run();

  const updated = ctx.db
    .select()
    .from(bomPcbAssets)
    .where(eq(bomPcbAssets.projectId, projectId))
    .get()!;
  return { asset: toAssetDto(updated), format: extracted.format };
}

export function registerPcbRoutes(app: FastifyInstance, ctx: DbContext) {
  // Get PCB asset metadata + placements + soldered state
  app.get('/api/v1/bom/projects/:id/pcb', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    const row = ctx.db.select().from(bomPcbAssets).where(eq(bomPcbAssets.projectId, id)).get();
    return { asset: row ? toAssetDto(row) : null };
  });

  // Upload Pick-and-Place (CPL) coordinates file (CSV / XLSX / TSV)
  app.post('/api/v1/bom/projects/:id/pcb/cpl', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    let filename = 'cpl.csv';
    let buffer: Buffer;

    if (req.isMultipart()) {
      const file = await req.file();
      if (!file) {
        return reply.code(400).send({ error: { code: 'NO_FILE', message: '请选择坐标文件' } });
      }
      filename = file.filename || 'cpl.csv';
      buffer = await file.toBuffer();
    } else {
      const parsed = z
        .object({ filename: z.string().optional(), csvText: z.string().min(1) })
        .safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '坐标内容为空' } });
      }
      filename = parsed.data.filename || 'cpl.csv';
      buffer = Buffer.from(parsed.data.csvText, 'utf8');
    }

    try {
      return applyCplBuffer(ctx, id, filename, buffer);
    } catch (e) {
      return reply.code(400).send({
        error: { code: 'EMPTY_CPL', message: (e as Error).message || '坐标解析失败' },
      });
    }
  });

  // Upload Gerber ZIP (generates top.svg & bottom.svg + exact board dimensions)
  app.post('/api/v1/bom/projects/:id/pcb/gerber', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: { code: 'NO_FILE', message: '请选择 Gerber ZIP 压缩包' } });
    }
    const filename = file.filename || 'gerber.zip';
    const buffer = await file.toBuffer();

    try {
      return await applyGerberBuffer(ctx, id, filename, buffer);
    } catch (e) {
      return reply.code(400).send({
        error: { code: 'INVALID_GERBER', message: (e as Error).message || 'Gerber 解析失败' },
      });
    }
  });

  // Upload optional EasyEDA 3D Model (.zip with OBJ+MTL, or .obj / .glb)
  app.post('/api/v1/bom/projects/:id/pcb/model3d', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: { code: 'NO_FILE', message: '请选择 3D 模型文件' } });
    }
    const filename = file.filename || 'model.zip';
    const buffer = await file.toBuffer();

    try {
      return await applyModel3dBuffer(ctx, id, filename, buffer);
    } catch (e) {
      return reply.code(400).send({
        error: { code: 'INVALID_3D_MODEL', message: (e as Error).message || '3D 模型解析失败' },
      });
    }
  });

  // Multi-file auto-detect upload (drop Gerber ZIP + CPL CSV/XLSX + 3D OBJ ZIP all at once!)
  app.post('/api/v1/bom/projects/:id/pcb/upload-auto', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    const summary: {
      cplCount?: number;
      gerberLayers?: number;
      model3dFormat?: string;
      skipped: string[];
      errors: string[];
    } = { skipped: [], errors: [] };

    const partsIter = req.parts();
    const collected: Array<{ filename: string; buffer: Buffer }> = [];
    for await (const part of partsIter) {
      if (part.type === 'file') {
        const buffer = await part.toBuffer();
        collected.push({ filename: part.filename || 'upload', buffer });
      }
    }

    if (collected.length === 0) {
      return reply.code(400).send({ error: { code: 'NO_FILE', message: '请拖入或选择至少一个 PCB 文件' } });
    }

    // Process Gerber first so exact board dimensions are set before CPL bounding-box fallback
    const classified = await Promise.all(
      collected.map(async (f) => ({
        ...f,
        kind: await classifyPcbFile(f.filename, f.buffer),
      }))
    );
    const order = { gerber: 0, cpl: 1, model3d: 2, unknown: 3 };
    classified.sort((a, b) => order[a.kind] - order[b.kind]);

    for (const item of classified) {
      try {
        if (item.kind === 'gerber') {
          const r = await applyGerberBuffer(ctx, id, item.filename, item.buffer);
          summary.gerberLayers = r.layerCount;
        } else if (item.kind === 'cpl') {
          const r = applyCplBuffer(ctx, id, item.filename, item.buffer);
          summary.cplCount = r.count;
        } else if (item.kind === 'model3d') {
          const r = await applyModel3dBuffer(ctx, id, item.filename, item.buffer);
          summary.model3dFormat = r.format;
        } else {
          summary.skipped.push(item.filename);
        }
      } catch (e) {
        summary.errors.push(`${item.filename}: ${(e as Error).message}`);
      }
    }

    const row = ctx.db.select().from(bomPcbAssets).where(eq(bomPcbAssets.projectId, id)).get();
    if (!row && summary.errors.length > 0) {
      return reply.code(400).send({
        error: { code: 'UPLOAD_FAILED', message: summary.errors.join('；') },
      });
    }
    return { asset: row ? toAssetDto(row) : null, summary };
  });

  // Resolve scanned QR / barcode (LCSC bag, PartDesk label, C-code, designator) to a BOM item
  app.post('/api/v1/bom/projects/:id/pcb/resolve-scan', async (req, reply) => {
    const { id } = req.params as { id: string };
    const detail = buildProjectDetail(ctx, id);
    if (!detail) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    const parsed = z
      .object({
        raw: z.string().min(1),
        broadcast: z.boolean().optional().default(false),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '扫码内容为空' } });
    }

    const raw = parsed.data.raw.trim();
    const barcode = parseComponentBarcode(raw);
    const upperRaw = raw.toUpperCase();

    let matchedItem = null as (typeof detail.items)[number] | null;
    let matchedBy = '';

    // 1. PartDesk printed label QR: PD:<partId> or partdesk:part:<partId>
    if (barcode.partId) {
      const partId = barcode.partId;
      matchedItem = detail.items.find((i) => i.matchedPartId === partId) ?? null;
      if (matchedItem) {
        matchedBy = '自印标签';
      } else {
        // Fallback: lookup part's LCSC code or value in inventory
        const invPart = ctx.db.select().from(parts).where(eq(parts.id, partId)).get();
        if (invPart?.lcscCode) {
          matchedItem =
            detail.items.find(
              (i) =>
                i.bomLcsc.toUpperCase() === invPart.lcscCode.toUpperCase() ||
                i.matchedPart?.lcscCode?.toUpperCase() === invPart.lcscCode.toUpperCase()
            ) ?? null;
          if (matchedItem) matchedBy = '标签立创号';
        }
      }
    }

    // 2. LCSC C-code (from JLC bag QR or direct Cxxxx entry)
    const lcscCode = (barcode.lcscCode || (/^C\d{4,10}$/i.test(upperRaw) ? upperRaw : '')).toUpperCase();
    if (!matchedItem && lcscCode) {
      matchedItem =
        detail.items.find(
          (i) =>
            i.bomLcsc.toUpperCase() === lcscCode ||
            i.matchedPart?.lcscCode?.toUpperCase() === lcscCode
        ) ?? null;
      if (matchedItem) matchedBy = `立创编号 ${lcscCode}`;
    }

    // 3. Direct designator match (e.g. "R15", "U3", "C35")
    if (!matchedItem) {
      matchedItem =
        detail.items.find((i) =>
          i.designators
            .split(/[,，\s]+/)
            .map((s) => s.trim().toUpperCase())
            .includes(upperRaw)
        ) ?? null;
      if (matchedItem) matchedBy = `位号 ${upperRaw}`;
    }

    // 4. Model / name / engineering value match
    if (!matchedItem) {
      const query = (barcode.model || raw).trim();
      const qLower = query.toLowerCase();
      const equiv = detectEquivQuery(query);
      matchedItem =
        detail.items.find((i) => {
          const hay = `${i.bomName} ${i.bomValue} ${i.matchedPart?.name ?? ''}`.toLowerCase();
          if (hay.includes(qLower)) return true;
          if (equiv && i.bomValue) {
            const iv = detectEquivQuery(i.bomValue);
            if (
              iv &&
              valuesEqual(
                iv.norm.valueNorm,
                iv.norm.valueUnit as ValueUnit,
                equiv.norm.valueNorm,
                equiv.norm.valueUnit
              )
            ) {
              return true;
            }
          }
          return false;
        }) ?? null;
      if (matchedItem) matchedBy = '型号/参数匹配';
    }

    if (!matchedItem) {
      return {
        matched: false,
        raw,
        lcscCode,
        message: `当前 BOM 中未找到与「${lcscCode || raw.slice(0, 32)}」匹配的器件`,
      };
    }

    const designators = matchedItem.designators
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    let receivers = 0;
    if (parsed.data.broadcast) {
      receivers = broadcastPcbEvent(id, {
        type: 'select',
        bomItemId: matchedItem.id,
        designators,
        label: `${matchedItem.bomName} (${matchedBy})`,
      });
    }

    return {
      matched: true,
      bomItemId: matchedItem.id,
      bomName: matchedItem.bomName,
      bomPkg: matchedItem.bomPkg,
      designators,
      matchedBy,
      lcscCode: matchedItem.matchedPart?.lcscCode || matchedItem.bomLcsc || lcscCode,
      storageLocation: matchedItem.matchedPart
        ? matchedItem.matchedPart.slotCode
          ? `${matchedItem.matchedPart.containerName} · ${matchedItem.matchedPart.slotCode}`
          : matchedItem.matchedPart.containerName
        : '库内未匹配',
      receivers,
    };
  });

  // SSE endpoint for live phone-to-PC 3D PCB remote sync
  app.get('/api/v1/bom/projects/:id/pcb/events', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });

    if (!sseClients.has(id)) sseClients.set(id, new Set());
    const set = sseClients.get(id)!;
    set.add(res);

    res.write(`data: ${JSON.stringify({ type: 'connected', clients: set.size, ts: Date.now() })}\n\n`);

    const hb = setInterval(() => {
      try {
        if (!res.writableEnded) res.write(': ping\n\n');
      } catch {
        clearInterval(hb);
        set.delete(res);
      }
    }, 25000);

    req.raw.on('close', () => {
      clearInterval(hb);
      set.delete(res);
      if (set.size === 0) sseClients.delete(id);
    });
  });

  // Phone remote command broadcast (select / solder / flip)
  app.post('/api/v1/bom/projects/:id/pcb/remote', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    const schema = z.object({
      action: z.enum(['select', 'solder', 'flip']),
      bomItemId: z.string().optional(),
      designators: z.array(z.string()).optional(),
      soldered: z.boolean().optional(),
      side: z.enum(['top', 'bottom']).optional(),
      label: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '遥控指令无效' } });
    }

    const d = parsed.data;
    let updatedAsset: BomPcbAssetDTO | null = null;

    if (d.action === 'solder' && d.designators && d.designators.length > 0 && d.soldered !== undefined) {
      const existing = ensureAssetRow(ctx, id);
      const set = new Set(safeJson<string[]>(existing.solderedJson, []));
      for (const des of d.designators.map((s) => s.trim()).filter(Boolean)) {
        if (d.soldered) set.add(des);
        else set.delete(des);
      }
      ctx.db
        .update(bomPcbAssets)
        .set({ solderedJson: JSON.stringify(Array.from(set)), updatedAt: Date.now() })
        .where(eq(bomPcbAssets.projectId, id))
        .run();
      const row = ctx.db.select().from(bomPcbAssets).where(eq(bomPcbAssets.projectId, id)).get()!;
      updatedAsset = toAssetDto(row);
    }

    const receivers = broadcastPcbEvent(id, {
      type: d.action,
      bomItemId: d.bomItemId,
      designators: d.designators,
      soldered: d.soldered,
      side: d.side,
      label: d.label,
      ...(updatedAsset ? { solderedDesignators: updatedAsset.solderedDesignators } : {}),
    });

    return { ok: true, receivers, ...(updatedAsset ? { asset: updatedAsset } : {}) };
  });

  // Update PCB preferences (solderMask, thickness, model3dOffset) or soldered designators progress
  app.patch('/api/v1/bom/projects/:id/pcb', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    const schema = z.object({
      solderMask: z.enum(['green', 'black', 'blue', 'white', 'purple', 'red']).optional(),
      thickness: z.coerce.number().min(0.4).max(5).optional(),
      model3dOffset: z
        .object({
          dx: z.number().optional(),
          dy: z.number().optional(),
          dz: z.number().optional(),
          rotX: z.number().optional(),
          rotY: z.number().optional(),
          rotZ: z.number().optional(),
          scale: z.number().min(0.01).max(1000).optional(),
        })
        .optional(),
      solderedDesignators: z.array(z.string()).optional(),
      toggleDesignators: z.array(z.string()).optional(),
      soldered: z.boolean().optional(),
      clearSoldered: z.boolean().optional(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '参数错误' } });
    }
    const d = parsed.data;
    const existing = ensureAssetRow(ctx, id);
    const updates: Partial<typeof bomPcbAssets.$inferInsert> = { updatedAt: Date.now() };
    let solderedChanged = false;

    if (d.solderMask !== undefined) updates.solderMask = d.solderMask;
    if (d.thickness !== undefined) updates.thickness = d.thickness;
    if (d.model3dOffset !== undefined) {
      const prev = safeJson<Partial<PcbModel3dOffset>>(existing.model3dOffsetJson, {});
      updates.model3dOffsetJson = JSON.stringify({ ...DEFAULT_OFFSET, ...prev, ...d.model3dOffset });
    }

    if (d.clearSoldered) {
      updates.solderedJson = '[]';
      solderedChanged = true;
    } else if (d.solderedDesignators !== undefined) {
      const uniq = Array.from(new Set(d.solderedDesignators.map((s) => s.trim()).filter(Boolean)));
      updates.solderedJson = JSON.stringify(uniq);
      solderedChanged = true;
    } else if (d.toggleDesignators && d.toggleDesignators.length > 0 && d.soldered !== undefined) {
      const set = new Set(safeJson<string[]>(existing.solderedJson, []));
      for (const des of d.toggleDesignators.map((s) => s.trim()).filter(Boolean)) {
        if (d.soldered) set.add(des);
        else set.delete(des);
      }
      updates.solderedJson = JSON.stringify(Array.from(set));
      solderedChanged = true;
    }

    ctx.db.update(bomPcbAssets).set(updates).where(eq(bomPcbAssets.projectId, id)).run();
    const updated = ctx.db
      .select()
      .from(bomPcbAssets)
      .where(eq(bomPcbAssets.projectId, id))
      .get()!;
    const dto = toAssetDto(updated);

    if (solderedChanged) {
      broadcastPcbEvent(id, {
        type: 'sync',
        solderedDesignators: dto.solderedDesignators,
      });
    }

    return { asset: dto };
  });

  // Delete PCB assets (all or selective: ?part=gerber|cpl|model3d)
  app.delete('/api/v1/bom/projects/:id/pcb', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { part } = (req.query || {}) as { part?: string };
    const existing = ctx.db
      .select()
      .from(bomPcbAssets)
      .where(eq(bomPcbAssets.projectId, id))
      .get();
    if (!existing) return { deleted: true };

    const pcbDir = path.join(ctx.uploadsDir, 'pcb', id);
    if (!part || part === 'all') {
      if (fs.existsSync(pcbDir)) fs.rmSync(pcbDir, { recursive: true, force: true });
      ctx.db.delete(bomPcbAssets).where(eq(bomPcbAssets.projectId, id)).run();
      return { deleted: true, asset: null };
    }

    const updates: Partial<typeof bomPcbAssets.$inferInsert> = { updatedAt: Date.now() };
    if (part === 'gerber') {
      for (const rel of [existing.topSvgPath, existing.bottomSvgPath]) {
        if (rel) {
          const abs = path.join(ctx.uploadsDir, rel);
          if (fs.existsSync(abs)) fs.unlinkSync(abs);
        }
      }
      updates.topSvgPath = '';
      updates.bottomSvgPath = '';
      updates.gerberFilename = '';
    } else if (part === 'cpl') {
      updates.cplFilename = '';
      updates.placementsJson = '[]';
    } else if (part === 'model3d') {
      const mDir = path.join(pcbDir, 'model');
      if (fs.existsSync(mDir)) fs.rmSync(mDir, { recursive: true, force: true });
      updates.model3dPath = '';
      updates.model3dMtlPath = '';
      updates.model3dFormat = '';
      updates.model3dFilename = '';
    }

    ctx.db.update(bomPcbAssets).set(updates).where(eq(bomPcbAssets.projectId, id)).run();
    const updated = ctx.db
      .select()
      .from(bomPcbAssets)
      .where(eq(bomPcbAssets.projectId, id))
      .get()!;
    return { deleted: true, asset: toAssetDto(updated) };
  });
}
