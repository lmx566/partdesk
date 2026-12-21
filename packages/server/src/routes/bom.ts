import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  normalizeEngineeringValue,
  normalizePackage,
  type BomCandidateDTO,
  type BomItemDTO,
  type BomItemStatus,
  type BomMappingDTO,
  type BomMatchType,
  type BomProjectDetailDTO,
  type BomProjectStatus,
  type BomProjectSummaryDTO,
  type BomUpdateDiffDTO,
  type MergedShortfallItemDTO,
  type MergedShortfallResponseDTO,
  type ValueUnit,
} from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import {
  bomItems,
  bomMatchMappings,
  bomProjects,
  containers,
  parts,
  stockLogs,
} from '../db/schema.js';
import { parseBomFile, type ParsedBomRow } from '../services/bom-parser.js';
import { buildBomFingerprint, matchBomRow, type MatchablePart } from '../services/bom-matcher.js';

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function loadMatchableParts(ctx: DbContext): MatchablePart[] {
  return ctx.db
    .select()
    .from(parts)
    .all()
    .map((p) => {
      const freshPkgNorm = normalizePackage(p.pkgRaw) || p.pkgNorm;
      const freshVal = p.valueRaw ? normalizeEngineeringValue(p.valueRaw, p.category) : null;
      return {
        id: p.id,
        name: p.name,
        category: p.category,
        valueRaw: p.valueRaw,
        valueNorm: freshVal && freshVal.valueNorm !== null ? freshVal.valueNorm : p.valueNorm,
        valueUnit:
          freshVal && freshVal.valueNorm !== null
            ? freshVal.valueUnit
            : (p.valueUnit as ValueUnit),
        pkgRaw: p.pkgRaw,
        pkgNorm: freshPkgNorm,
        qty: p.qty,
        lcscCode: p.lcscCode,
        aliases: safeJson<string[]>(p.aliasesJson, []),
      };
    });
}

export function loadMappingsMap(ctx: DbContext): Map<string, string> {
  const rows = ctx.db.select().from(bomMatchMappings).all();
  return new Map(rows.map((r) => [r.bomFingerprint, r.partId]));
}

function deriveProjectStatus(
  items: Array<{ perBoard: number; issuedQty: number }>,
  boardQty: number
): BomProjectStatus {
  if (items.length === 0) return 'preparing';
  let allIssued = true;
  let anyIssued = false;
  for (const item of items) {
    const need = item.perBoard * boardQty;
    if (item.issuedQty > 0) anyIssued = true;
    if (item.issuedQty < need) allIssued = false;
  }
  if (allIssued && anyIssued) return 'completed';
  if (anyIssued) return 'building';
  return 'preparing';
}

export function syncProjectStatus(ctx: DbContext, projectId: string): BomProjectStatus {
  const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, projectId)).get();
  if (!proj) return 'preparing';
  const rows = ctx.db.select().from(bomItems).where(eq(bomItems.projectId, projectId)).all();
  const nextStatus = deriveProjectStatus(rows, proj.boardQty);
  ctx.db
    .update(bomProjects)
    .set({
      status: nextStatus,
      deductedAt: nextStatus === 'preparing' ? null : proj.deductedAt ?? Date.now(),
      updatedAt: Date.now(),
    })
    .where(eq(bomProjects.id, projectId))
    .run();
  return nextStatus;
}

function evaluateProject(
  proj: typeof bomProjects.$inferSelect,
  rawItems: Array<typeof bomItems.$inferSelect>,
  partMap: Map<string, typeof parts.$inferSelect>,
  containerMap: Map<string, string>
): BomProjectDetailDTO {
  let issuedCount = 0;
  let okCount = 0;
  let lowCount = 0;
  let missingCount = 0;
  let shortfallItemCount = 0;
  let unitCost = 0;

  const items: BomItemDTO[] = rawItems.map((row) => {
    const needQty = row.perBoard * proj.boardQty;
    const issuedQty = Math.max(0, row.issuedQty || 0);
    const remainingQty = Math.max(0, needQty - issuedQty);
    const p = row.matchedPartId ? partMap.get(row.matchedPartId) || null : null;

    if (p) {
      unitCost += row.perBoard * (p.unitPrice || 0);
    }

    let status: BomItemStatus;
    let shortfall = 0;

    if (remainingQty === 0) {
      status = 'issued';
      shortfall = 0;
      issuedCount++;
    } else if (!p) {
      status = 'missing';
      shortfall = remainingQty;
      missingCount++;
      shortfallItemCount++;
    } else if (p.qty < remainingQty) {
      status = issuedQty > 0 ? 'partial' : 'low';
      shortfall = remainingQty - p.qty;
      lowCount++;
      shortfallItemCount++;
    } else {
      status = issuedQty > 0 ? 'partial' : 'ok';
      shortfall = 0;
      okCount++;
    }

    const storedCands = safeJson<Array<{ partId: string; reason: string }>>(row.candidateIdsJson, []);
    const candidates: BomCandidateDTO[] = storedCands
      .map((c) => {
        const cp = partMap.get(c.partId);
        if (!cp) return null;
        const cName = cp.containerId ? containerMap.get(cp.containerId) || '未分配' : '未分配';
        return {
          partId: cp.id,
          name: cp.name,
          pkgRaw: cp.pkgRaw,
          valueRaw: cp.valueRaw,
          qty: cp.qty,
          locationLabel: cp.slotCode ? `${cName} · ${cp.slotCode}` : cName,
          reason: c.reason,
        };
      })
      .filter((x): x is BomCandidateDTO => x !== null);

    return {
      id: row.id,
      projectId: row.projectId,
      designators: row.designators,
      bomName: row.bomName,
      bomValue: row.bomValue,
      bomPkg: row.bomPkg,
      bomLcsc: row.bomLcsc,
      perBoard: row.perBoard,
      needQty,
      issuedQty,
      remainingQty,
      matchedPartId: p ? p.id : null,
      matchedPart: p
        ? {
            id: p.id,
            name: p.name,
            pkgRaw: p.pkgRaw,
            valueRaw: p.valueRaw,
            qty: p.qty,
            unitPrice: p.unitPrice,
            containerId: p.containerId,
            containerName: p.containerId ? containerMap.get(p.containerId) || '未分配' : '未分配',
            slotCode: p.slotCode,
            lcscCode: p.lcscCode,
          }
        : null,
      matchType: row.matchType as BomMatchType,
      matchNote: row.matchNote,
      candidates,
      picked: Boolean(row.picked) || remainingQty === 0,
      inCart: Boolean(row.inCart),
      status,
      shortfall,
    };
  });

  const roundedUnitCost = Number(unitCost.toFixed(2));
  const derivedStatus = deriveProjectStatus(rawItems, proj.boardQty);

  return {
    id: proj.id,
    name: proj.name,
    version: proj.version || 'v1.0',
    note: proj.note || '',
    filename: proj.filename,
    boardQty: proj.boardQty,
    status: derivedStatus,
    archived: Boolean(proj.archived),
    itemCount: items.length,
    issuedItemCount: issuedCount,
    readyItemCount: okCount,
    shortfallItemCount,
    unitCost: roundedUnitCost,
    totalCost: Number((roundedUnitCost * proj.boardQty).toFixed(2)),
    deductedAt: proj.deductedAt,
    createdAt: proj.createdAt,
    updatedAt: proj.updatedAt,
    kpis: {
      total: items.length,
      issued: issuedCount,
      ok: okCount,
      low: lowCount,
      missing: missingCount,
    },
    items,
  };
}

export interface ShortfallExportRow {
  bomName: string;
  bomPkg: string;
  designators: string;
  remainingQty: number;
  stockQty: number;
  shortfall: number;
  lcscCode: string;
  isMissing: boolean;
  mergedCount: number;
  inCart: boolean;
}

export type ShortfallScope = 'all' | 'missing' | 'low';

export function buildShortfallExportRows(
  detail: BomProjectDetailDTO,
  scope: ShortfallScope = 'all',
  merge = true,
  excludeCart = false
): ShortfallExportRow[] {
  if (!merge) {
    return detail.items
      .filter((i) => {
        if (i.shortfall <= 0) return false;
        if (excludeCart && i.inCart) return false;
        if (scope === 'missing') return !i.matchedPart;
        if (scope === 'low') return Boolean(i.matchedPart);
        return true;
      })
      .map((i) => ({
        bomName: i.bomName,
        bomPkg: i.bomPkg,
        designators: i.designators,
        remainingQty: i.remainingQty,
        stockQty: i.matchedPart ? i.matchedPart.qty : 0,
        shortfall: i.shortfall,
        lcscCode: i.matchedPart?.lcscCode || i.bomLcsc || '',
        isMissing: !i.matchedPart,
        mergedCount: 1,
        inCart: i.inCart,
      }));
  }

  interface Agg {
    bomName: string;
    bomPkg: string;
    designators: Set<string>;
    remainingQty: number;
    stockQty: number;
    lcscCode: string;
    isMissing: boolean;
    mergedCount: number;
    inCartCount: number;
  }

  const aggMap = new Map<string, Agg>();
  for (const i of detail.items) {
    if (i.remainingQty <= 0) continue;
    const key = i.matchedPart
      ? `part:${i.matchedPart.id}`
      : `unmatched:${buildBomFingerprint(i.bomName, i.bomPkg, i.bomLcsc)}`;
    let agg = aggMap.get(key);
    if (!agg) {
      agg = {
        bomName: i.matchedPart ? i.matchedPart.name : i.bomName,
        bomPkg: i.matchedPart ? i.matchedPart.pkgRaw || i.bomPkg : i.bomPkg,
        designators: new Set<string>(),
        remainingQty: 0,
        stockQty: i.matchedPart ? i.matchedPart.qty : 0,
        lcscCode: i.matchedPart?.lcscCode || i.bomLcsc || '',
        isMissing: !i.matchedPart,
        mergedCount: 0,
        inCartCount: 0,
      };
      aggMap.set(key, agg);
    }
    agg.remainingQty += i.remainingQty;
    agg.mergedCount += 1;
    if (i.inCart) agg.inCartCount += 1;
    if (!agg.lcscCode && i.bomLcsc) agg.lcscCode = i.bomLcsc;
    for (const d of i.designators.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)) {
      agg.designators.add(d);
    }
  }

  const rows: ShortfallExportRow[] = [];
  for (const agg of aggMap.values()) {
    const shortfall = Math.max(0, agg.remainingQty - agg.stockQty);
    if (shortfall <= 0) continue;
    const inCart = agg.mergedCount > 0 && agg.inCartCount === agg.mergedCount;
    if (excludeCart && inCart) continue;
    if (scope === 'missing' && !agg.isMissing) continue;
    if (scope === 'low' && agg.isMissing) continue;
    rows.push({
      bomName: agg.bomName,
      bomPkg: agg.bomPkg,
      designators: Array.from(agg.designators).join(','),
      remainingQty: agg.remainingQty,
      stockQty: agg.stockQty,
      shortfall,
      lcscCode: agg.lcscCode,
      isMissing: agg.isMissing,
      mergedCount: agg.mergedCount,
      inCart,
    });
  }
  return rows;
}

export function applyBomRevisionUpdate(
  ctx: DbContext,
  projectId: string,
  opts: { filename?: string; version?: string; newRows: ParsedBomRow[] }
): { diff: BomUpdateDiffDTO; project: BomProjectDetailDTO } | null {
  const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, projectId)).get();
  if (!proj) return null;

  const filename = opts.filename?.trim() || proj.filename;
  let nextVersion = opts.version?.trim() || undefined;

  // Auto-bump version if not explicitly provided (v1.0 -> v1.1)
  if (!nextVersion) {
    const fileVer = filename.match(/(v\d+(?:\.\d+)*)/i);
    if (fileVer && fileVer[1].toLowerCase() !== proj.version.toLowerCase()) {
      nextVersion = fileVer[1].toLowerCase();
    } else {
      const vm = proj.version.match(/^(v?\d+\.)(\d+)$/i);
      nextVersion = vm ? `${vm[1]}${parseInt(vm[2], 10) + 1}` : `${proj.version}.1`;
    }
  }

  const existingItems = ctx.db.select().from(bomItems).where(eq(bomItems.projectId, projectId)).all();
  const matchableParts = loadMatchableParts(ctx);
  const mappings = loadMappingsMap(ctx);
  const now = Date.now();

  const diff: BomUpdateDiffDTO = {
    added: [],
    removed: [],
    changed: [],
    unchangedCount: 0,
  };

  const matchedExistingIds = new Set<string>();

  const tx = ctx.sqlite.transaction(() => {
    for (const row of opts.newRows) {
      const rowFp = buildBomFingerprint(row.bomName, row.bomPkg, row.bomLcsc);
      const existing = existingItems.find((ex) => {
        if (matchedExistingIds.has(ex.id)) return false;
        const exFp = buildBomFingerprint(ex.bomName, ex.bomPkg, ex.bomLcsc);
        if (exFp === rowFp) return true;
        const exAlt = buildBomFingerprint(ex.bomName, ex.bomPkg, '');
        const rowAlt = buildBomFingerprint(row.bomName, row.bomPkg, '');
        return exAlt === rowAlt;
      });

      if (existing) {
        matchedExistingIds.add(existing.id);
        if (existing.perBoard !== row.perBoard) {
          diff.changed.push({
            bomName: row.bomName,
            bomPkg: row.bomPkg,
            oldPerBoard: existing.perBoard,
            newPerBoard: row.perBoard,
          });
        } else {
          diff.unchangedCount++;
        }
        ctx.db
          .update(bomItems)
          .set({
            designators: row.designators,
            bomName: row.bomName,
            bomValue: row.bomValue,
            bomPkg: row.bomPkg,
            bomLcsc: row.bomLcsc,
            perBoard: row.perBoard,
          })
          .where(eq(bomItems.id, existing.id))
          .run();
      } else {
        const m = matchBomRow(row, matchableParts, mappings);
        ctx.db
          .insert(bomItems)
          .values({
            id: `bi_${nanoid(10)}`,
            projectId,
            designators: row.designators,
            bomName: row.bomName,
            bomValue: row.bomValue,
            bomPkg: row.bomPkg,
            bomLcsc: row.bomLcsc,
            perBoard: row.perBoard,
            issuedQty: 0,
            matchedPartId: m.matchedPartId,
            matchType: m.matchType,
            matchNote: m.matchNote,
            candidateIdsJson: JSON.stringify(
              m.candidates.map((c) => ({ partId: c.partId, reason: c.reason }))
            ),
            picked: 0,
          })
          .run();
        diff.added.push({
          bomName: row.bomName,
          bomPkg: row.bomPkg,
          perBoard: row.perBoard,
          designators: row.designators,
        });
      }
    }

    // Remove old rows no longer in new BOM (auto-revert stock if already issued)
    for (const ex of existingItems) {
      if (matchedExistingIds.has(ex.id)) continue;
      let revertedQty = 0;
      if (ex.issuedQty > 0 && ex.matchedPartId) {
        const p = ctx.db.select().from(parts).where(eq(parts.id, ex.matchedPartId)).get();
        if (p) {
          const nextQty = p.qty + ex.issuedQty;
          ctx.db.update(parts).set({ qty: nextQty, updatedAt: now }).where(eq(parts.id, p.id)).run();
          ctx.db
            .insert(stockLogs)
            .values({
              id: `log_${nanoid(10)}`,
              partId: p.id,
              delta: ex.issuedQty,
              qtyAfter: nextQty,
              reason: 'bom_revert',
              refId: projectId,
              createdAt: now,
            })
            .run();
          revertedQty = ex.issuedQty;
        }
      }
      ctx.db.delete(bomItems).where(eq(bomItems.id, ex.id)).run();
      diff.removed.push({
        bomName: ex.bomName,
        bomPkg: ex.bomPkg,
        perBoard: ex.perBoard,
        revertedQty,
      });
    }

    ctx.db
      .update(bomProjects)
      .set({ filename, version: nextVersion!, updatedAt: now })
      .where(eq(bomProjects.id, projectId))
      .run();
    syncProjectStatus(ctx, projectId);
  });
  tx();

  return { diff, project: buildProjectDetail(ctx, projectId)! };
}

export function buildProjectDetail(ctx: DbContext, projectId: string): BomProjectDetailDTO | null {
  const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, projectId)).get();
  if (!proj) return null;

  const rawItems = ctx.db.select().from(bomItems).where(eq(bomItems.projectId, projectId)).all();
  const partMap = new Map(ctx.db.select().from(parts).all().map((p) => [p.id, p]));
  const containerMap = new Map(ctx.db.select().from(containers).all().map((c) => [c.id, c.name]));

  return evaluateProject(proj, rawItems, partMap, containerMap);
}

function computeMergedShortfall(ctx: DbContext, projectIds: string[]): MergedShortfallResponseDTO {
  const uniqueIds = Array.from(new Set(projectIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { projects: [], items: [], conflictCount: 0 };
  }

  const selectedProjects = ctx.db
    .select()
    .from(bomProjects)
    .where(inArray(bomProjects.id, uniqueIds))
    .all();

  const projMap = new Map(selectedProjects.map((p) => [p.id, p]));
  const allParts = ctx.db.select().from(parts).all();
  const partMap = new Map(allParts.map((p) => [p.id, p]));
  const rows = ctx.db.select().from(bomItems).where(inArray(bomItems.projectId, uniqueIds)).all();

  interface Agg {
    key: string;
    partId: string | null;
    name: string;
    pkg: string;
    lcscCode: string;
    totalNeed: number;
    stockQty: number;
    maxSingleNeed: number;
    sourcesMap: Map<string, { projectId: string; projectName: string; qty: number }>;
  }

  const aggMap = new Map<string, Agg>();

  for (const row of rows) {
    const proj = projMap.get(row.projectId);
    if (!proj) continue;
    const needQty = row.perBoard * proj.boardQty;
    const remainingQty = Math.max(0, needQty - (row.issuedQty || 0));
    if (remainingQty <= 0) continue;

    const matchedPart = row.matchedPartId ? partMap.get(row.matchedPartId) || null : null;
    const key = matchedPart
      ? `part:${matchedPart.id}`
      : `unmatched:${buildBomFingerprint(row.bomName, row.bomPkg, row.bomLcsc)}`;

    let agg = aggMap.get(key);
    if (!agg) {
      agg = {
        key,
        partId: matchedPart ? matchedPart.id : null,
        name: matchedPart ? matchedPart.name : row.bomName,
        pkg: matchedPart ? matchedPart.pkgRaw || row.bomPkg : row.bomPkg,
        lcscCode: matchedPart?.lcscCode || row.bomLcsc || '',
        totalNeed: 0,
        stockQty: matchedPart ? matchedPart.qty : 0,
        maxSingleNeed: 0,
        sourcesMap: new Map(),
      };
      aggMap.set(key, agg);
    }

    agg.totalNeed += remainingQty;
    const prevSource = agg.sourcesMap.get(proj.id);
    const nextProjQty = (prevSource?.qty ?? 0) + remainingQty;
    agg.sourcesMap.set(proj.id, {
      projectId: proj.id,
      projectName: proj.name,
      qty: nextProjQty,
    });
    if (nextProjQty > agg.maxSingleNeed) agg.maxSingleNeed = nextProjQty;
  }

  const mergedItems: MergedShortfallItemDTO[] = [];
  let conflictCount = 0;

  for (const agg of aggMap.values()) {
    const shortfall = Math.max(0, agg.totalNeed - agg.stockQty);
    if (shortfall <= 0) continue;

    // Cross-project conflict: individually every project's remaining need fits in stock,
    // yet combined demand exceeds stock!
    const conflict =
      agg.partId !== null &&
      agg.sourcesMap.size > 1 &&
      agg.stockQty > 0 &&
      agg.maxSingleNeed <= agg.stockQty &&
      agg.totalNeed > agg.stockQty;
    if (conflict) conflictCount++;

    mergedItems.push({
      key: agg.key,
      partId: agg.partId,
      name: agg.name,
      pkg: agg.pkg,
      lcscCode: agg.lcscCode,
      totalNeed: agg.totalNeed,
      stockQty: agg.stockQty,
      shortfall,
      conflict,
      sources: Array.from(agg.sourcesMap.values()),
    });
  }

  mergedItems.sort((a, b) => {
    if (a.conflict !== b.conflict) return a.conflict ? -1 : 1;
    return b.shortfall - a.shortfall;
  });

  return {
    projects: selectedProjects.map((p) => ({
      id: p.id,
      name: p.name,
      version: p.version || 'v1.0',
      boardQty: p.boardQty,
    })),
    items: mergedItems,
    conflictCount,
  };
}

export function registerBomRoutes(app: FastifyInstance, ctx: DbContext) {
  // List all BOM projects with live progress & cost summaries
  app.get('/api/v1/bom/projects', async (req) => {
    const { archived } = req.query as { archived?: string };
    let projs = ctx.db.select().from(bomProjects).orderBy(desc(bomProjects.updatedAt)).all();

    if (archived === 'true') {
      projs = projs.filter((p) => p.archived === 1);
    } else if (archived === 'false') {
      projs = projs.filter((p) => p.archived === 0);
    }

    const allItems = ctx.db.select().from(bomItems).all();
    const partMap = new Map(ctx.db.select().from(parts).all().map((p) => [p.id, p]));
    const containerMap = new Map(ctx.db.select().from(containers).all().map((c) => [c.id, c.name]));

    const items: BomProjectSummaryDTO[] = projs.map((p) => {
      const pItems = allItems.filter((i) => i.projectId === p.id);
      const detail = evaluateProject(p, pItems, partMap, containerMap);
      return {
        id: detail.id,
        name: detail.name,
        version: detail.version,
        note: detail.note,
        filename: detail.filename,
        boardQty: detail.boardQty,
        status: detail.status,
        archived: detail.archived,
        itemCount: detail.itemCount,
        issuedItemCount: detail.issuedItemCount,
        readyItemCount: detail.readyItemCount,
        shortfallItemCount: detail.shortfallItemCount,
        unitCost: detail.unitCost,
        deductedAt: detail.deductedAt,
        createdAt: detail.createdAt,
        updatedAt: detail.updatedAt,
      };
    });

    return { items };
  });

  // Import BOM (supports multipart file upload OR JSON { filename, csvText, boardQty })
  app.post('/api/v1/bom/import', async (req, reply) => {
    let filename = 'bom.csv';
    let buffer: Buffer;
    let boardQty = 1;

    if (req.isMultipart()) {
      const file = await req.file();
      if (!file) {
        return reply.code(400).send({ error: { code: 'NO_FILE', message: '请选择 BOM 文件' } });
      }
      filename = file.filename || 'bom.csv';
      buffer = await file.toBuffer();
      const qtyField = file.fields?.boardQty;
      if (qtyField && 'value' in qtyField) {
        const parsedQty = parseInt(String(qtyField.value), 10);
        if (Number.isFinite(parsedQty) && parsedQty >= 1) boardQty = parsedQty;
      }
    } else {
      const schema = z.object({
        filename: z.string().default('bom.csv'),
        csvText: z.string().min(1),
        boardQty: z.coerce.number().int().min(1).max(100).default(1),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: 'BOM 内容为空' } });
      }
      filename = parsed.data.filename;
      buffer = Buffer.from(parsed.data.csvText, 'utf8');
      boardQty = parsed.data.boardQty;
    }

    const parsedRows = parseBomFile(filename, buffer);
    if (parsedRows.length === 0) {
      return reply.code(400).send({
        error: { code: 'EMPTY_BOM', message: '未能识别有效 BOM 行，请确认包含器件名/位号/封装列' },
      });
    }

    const matchableParts = loadMatchableParts(ctx);
    const mappings = loadMappingsMap(ctx);
    const now = Date.now();
    const projectId = `bom_${nanoid(10)}`;
    const baseName = filename.replace(/\.(csv|xlsx|xls|tsv)$/i, '');
    const verMatch = baseName.match(/(v\d+(?:\.\d+)*)/i);
    const version = verMatch ? verMatch[1].toLowerCase() : 'v1.0';
    const projectName = baseName.replace(/[_\s-]*v\d+(?:\.\d+)*/i, '').trim() || baseName;

    const tx = ctx.sqlite.transaction(() => {
      ctx.db
        .insert(bomProjects)
        .values({
          id: projectId,
          name: projectName,
          version,
          note: '',
          filename,
          boardQty,
          status: 'preparing',
          archived: 0,
          deductedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      for (const row of parsedRows) {
        const m = matchBomRow(row, matchableParts, mappings);
        ctx.db
          .insert(bomItems)
          .values({
            id: `bi_${nanoid(10)}`,
            projectId,
            designators: row.designators,
            bomName: row.bomName,
            bomValue: row.bomValue,
            bomPkg: row.bomPkg,
            bomLcsc: row.bomLcsc,
            perBoard: row.perBoard,
            issuedQty: 0,
            matchedPartId: m.matchedPartId,
            matchType: m.matchType,
            matchNote: m.matchNote,
            candidateIdsJson: JSON.stringify(
              m.candidates.map((c) => ({ partId: c.partId, reason: c.reason }))
            ),
            picked: 0,
          })
          .run();
      }
    });
    tx();

    const detail = buildProjectDetail(ctx, projectId)!;
    return reply.code(201).send(detail);
  });

  // Get single BOM project detail
  app.get('/api/v1/bom/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const detail = buildProjectDetail(ctx, id);
    if (!detail) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    return detail;
  });

  // Update project (name / version / note / boardQty / archived)
  app.patch('/api/v1/bom/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    const schema = z.object({
      name: z.string().min(1).optional(),
      version: z.string().min(1).max(32).optional(),
      note: z.string().optional(),
      boardQty: z.coerce.number().int().min(1).max(200).optional(),
      archived: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '参数错误' } });
    }
    const d = parsed.data;
    ctx.db
      .update(bomProjects)
      .set({
        name: d.name !== undefined ? d.name.trim() : proj.name,
        version: d.version !== undefined ? d.version.trim() : proj.version,
        note: d.note !== undefined ? d.note : proj.note,
        boardQty: d.boardQty ?? proj.boardQty,
        archived: d.archived !== undefined ? (d.archived ? 1 : 0) : proj.archived,
        updatedAt: Date.now(),
      })
      .where(eq(bomProjects.id, id))
      .run();

    syncProjectStatus(ctx, id);
    return buildProjectDetail(ctx, id);
  });

  // Delete project
  app.delete('/api/v1/bom/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    ctx.db.delete(bomProjects).where(eq(bomProjects.id, id)).run();
    return { deleted: true, id };
  });

  // Update single BOM item (manual bind + remember mapping, or picked toggle)
  app.patch('/api/v1/bom/projects/:id/items/:itemId', async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const item = ctx.db.select().from(bomItems).where(eq(bomItems.id, itemId)).get();
    if (!item || item.projectId !== id) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 明细项不存在' } });
    }

    const schema = z.object({
      matchedPartId: z.string().nullable().optional(),
      matchNote: z.string().optional(),
      remember: z.boolean().default(true),
      picked: z.boolean().optional(),
      inCart: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '参数错误' } });
    }
    const d = parsed.data;
    const now = Date.now();

    const tx = ctx.sqlite.transaction(() => {
      const updates: Partial<typeof bomItems.$inferInsert> = {};
      if (d.picked !== undefined) {
        updates.picked = d.picked ? 1 : 0;
      }
      if (d.inCart !== undefined) {
        updates.inCart = d.inCart ? 1 : 0;
      }
      if (d.matchedPartId !== undefined) {
        updates.matchedPartId = d.matchedPartId;
        updates.matchType = d.matchedPartId ? 'memory' : 'missing';
        updates.matchNote = d.matchNote ?? (d.matchedPartId ? '手动指定' : '');

        const fp = buildBomFingerprint(item.bomName, item.bomPkg, item.bomLcsc);
        if (!d.matchedPartId) {
          // Unbinding clears any saved mapping memory for this BOM item
          ctx.db.delete(bomMatchMappings).where(eq(bomMatchMappings.bomFingerprint, fp)).run();
          if (item.bomLcsc) {
            const altFp = buildBomFingerprint(item.bomName, item.bomPkg, '');
            ctx.db.delete(bomMatchMappings).where(eq(bomMatchMappings.bomFingerprint, altFp)).run();
          }
        } else if (d.remember) {
          const existingMap = ctx.db
            .select()
            .from(bomMatchMappings)
            .where(eq(bomMatchMappings.bomFingerprint, fp))
            .get();
          if (existingMap) {
            ctx.db
              .update(bomMatchMappings)
              .set({ partId: d.matchedPartId, hitCount: existingMap.hitCount + 1, updatedAt: now })
              .where(eq(bomMatchMappings.id, existingMap.id))
              .run();
          } else {
            ctx.db
              .insert(bomMatchMappings)
              .values({
                id: `map_${nanoid(10)}`,
                bomFingerprint: fp,
                partId: d.matchedPartId,
                hitCount: 1,
                updatedAt: now,
              })
              .run();
          }
        }
      }

      if (Object.keys(updates).length > 0) {
        ctx.db.update(bomItems).set(updates).where(eq(bomItems.id, itemId)).run();
        ctx.db.update(bomProjects).set({ updatedAt: now }).where(eq(bomProjects.id, id)).run();
      }
    });
    tx();

    return buildProjectDetail(ctx, id);
  });

  // Batch toggle "in cart" (已加购) state for BOM items (supports merged rows & clearAll)
  app.post('/api/v1/bom/projects/:id/items/cart', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    const schema = z.object({
      itemIds: z.array(z.string().min(1)).optional(),
      inCart: z.boolean().optional(),
      clearAll: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '参数错误' } });
    }
    const { itemIds, inCart, clearAll } = parsed.data;
    const now = Date.now();

    const tx = ctx.sqlite.transaction(() => {
      if (clearAll) {
        ctx.db.update(bomItems).set({ inCart: 0 }).where(eq(bomItems.projectId, id)).run();
      } else if (itemIds && itemIds.length > 0 && inCart !== undefined) {
        ctx.db
          .update(bomItems)
          .set({ inCart: inCart ? 1 : 0 })
          .where(and(eq(bomItems.projectId, id), inArray(bomItems.id, itemIds)))
          .run();
      }
      ctx.db.update(bomProjects).set({ updatedAt: now }).where(eq(bomProjects.id, id)).run();
    });
    tx();

    return buildProjectDetail(ctx, id);
  });

  // Per-item issue (granular progress!)
  app.post('/api/v1/bom/projects/:id/items/:itemId/issue', async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    const item = ctx.db.select().from(bomItems).where(eq(bomItems.id, itemId)).get();
    if (!proj || !item || item.projectId !== id) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 明细项不存在' } });
    }
    if (!item.matchedPartId) {
      return reply.code(400).send({ error: { code: 'UNMATCHED', message: '请先绑定库内元器件' } });
    }
    const part = ctx.db.select().from(parts).where(eq(parts.id, item.matchedPartId)).get();
    if (!part) {
      return reply.code(404).send({ error: { code: 'PART_NOT_FOUND', message: '关联器件不存在' } });
    }

    const needQty = item.perBoard * proj.boardQty;
    const remainingQty = Math.max(0, needQty - item.issuedQty);
    if (remainingQty === 0) {
      return reply.code(409).send({ error: { code: 'ALREADY_ISSUED', message: '该项已全部出库' } });
    }

    const body = (req.body || {}) as { qty?: number };
    const requested = body.qty ? Math.min(remainingQty, Math.max(1, Math.floor(body.qty))) : remainingQty;
    const actualIssue = Math.min(requested, part.qty);
    if (actualIssue <= 0) {
      return reply.code(400).send({ error: { code: 'OUT_OF_STOCK', message: '当前库存为 0，无法出库' } });
    }

    const now = Date.now();
    const tx = ctx.sqlite.transaction(() => {
      const nextPartQty = part.qty - actualIssue;
      const nextIssued = item.issuedQty + actualIssue;
      ctx.db.update(parts).set({ qty: nextPartQty, updatedAt: now }).where(eq(parts.id, part.id)).run();
      ctx.db
        .update(bomItems)
        .set({ issuedQty: nextIssued, picked: nextIssued >= needQty ? 1 : item.picked })
        .where(eq(bomItems.id, itemId))
        .run();
      ctx.db
        .insert(stockLogs)
        .values({
          id: `log_${nanoid(10)}`,
          partId: part.id,
          delta: -actualIssue,
          qtyAfter: nextPartQty,
          reason: 'bom_deduct',
          refId: id,
          createdAt: now,
        })
        .run();
      syncProjectStatus(ctx, id);
    });
    tx();

    return { issued: actualIssue, project: buildProjectDetail(ctx, id) };
  });

  // Per-item revert
  app.post('/api/v1/bom/projects/:id/items/:itemId/revert', async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    const item = ctx.db.select().from(bomItems).where(eq(bomItems.id, itemId)).get();
    if (!proj || !item || item.projectId !== id) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 明细项不存在' } });
    }
    if (item.issuedQty <= 0) {
      return reply.code(409).send({ error: { code: 'NOT_ISSUED', message: '该项尚未出库' } });
    }

    const body = (req.body || {}) as { qty?: number };
    const revertQty = body.qty ? Math.min(item.issuedQty, Math.max(1, Math.floor(body.qty))) : item.issuedQty;
    const now = Date.now();

    const tx = ctx.sqlite.transaction(() => {
      if (item.matchedPartId) {
        const part = ctx.db.select().from(parts).where(eq(parts.id, item.matchedPartId)).get();
        if (part) {
          const nextPartQty = part.qty + revertQty;
          ctx.db.update(parts).set({ qty: nextPartQty, updatedAt: now }).where(eq(parts.id, part.id)).run();
          ctx.db
            .insert(stockLogs)
            .values({
              id: `log_${nanoid(10)}`,
              partId: part.id,
              delta: revertQty,
              qtyAfter: nextPartQty,
              reason: 'bom_revert',
              refId: id,
              createdAt: now,
            })
            .run();
        }
      }
      const nextIssued = item.issuedQty - revertQty;
      ctx.db
        .update(bomItems)
        .set({ issuedQty: nextIssued, picked: nextIssued > 0 ? item.picked : 0 })
        .where(eq(bomItems.id, itemId))
        .run();
      syncProjectStatus(ctx, id);
    });
    tx();

    return { reverted: revertQty, project: buildProjectDetail(ctx, id) };
  });

  // Batch issue all ready (matched & sufficient stock) items
  app.post('/api/v1/bom/projects/:id/issue-ready', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    const items = ctx.db.select().from(bomItems).where(eq(bomItems.projectId, id)).all();
    const now = Date.now();
    let issuedCount = 0;

    const tx = ctx.sqlite.transaction(() => {
      for (const item of items) {
        if (!item.matchedPartId) continue;
        const need = item.perBoard * proj.boardQty;
        const remaining = Math.max(0, need - item.issuedQty);
        if (remaining <= 0) continue;

        const part = ctx.db.select().from(parts).where(eq(parts.id, item.matchedPartId)).get();
        if (!part || part.qty < remaining) continue;

        const nextQty = part.qty - remaining;
        ctx.db.update(parts).set({ qty: nextQty, updatedAt: now }).where(eq(parts.id, part.id)).run();
        ctx.db
          .update(bomItems)
          .set({ issuedQty: item.issuedQty + remaining, picked: 1 })
          .where(eq(bomItems.id, item.id))
          .run();
        ctx.db
          .insert(stockLogs)
          .values({
            id: `log_${nanoid(10)}`,
            partId: part.id,
            delta: -remaining,
            qtyAfter: nextQty,
            reason: 'bom_deduct',
            refId: id,
            createdAt: now,
          })
          .run();
        issuedCount++;
      }
      syncProjectStatus(ctx, id);
    });
    tx();

    return { issuedCount, project: buildProjectDetail(ctx, id) };
  });

  // Rematch items against latest inventory (preserves already issued rows!)
  app.post('/api/v1/bom/projects/:id/rematch', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    const items = ctx.db.select().from(bomItems).where(eq(bomItems.projectId, id)).all();
    const matchableParts = loadMatchableParts(ctx);
    const mappings = loadMappingsMap(ctx);

    const tx = ctx.sqlite.transaction(() => {
      for (const item of items) {
        // Keep existing binding if this item already has issued quantity
        if (item.issuedQty > 0 && item.matchedPartId) continue;
        const m = matchBomRow(
          {
            designators: item.designators,
            bomName: item.bomName,
            bomValue: item.bomValue,
            bomPkg: item.bomPkg,
            bomLcsc: item.bomLcsc,
            mfgPart: '',
            perBoard: item.perBoard,
          },
          matchableParts,
          mappings
        );
        ctx.db
          .update(bomItems)
          .set({
            matchedPartId: m.matchedPartId,
            matchType: m.matchType,
            matchNote: m.matchNote,
            candidateIdsJson: JSON.stringify(
              m.candidates.map((c) => ({ partId: c.partId, reason: c.reason }))
            ),
          })
          .where(eq(bomItems.id, item.id))
          .run();
      }
      ctx.db.update(bomProjects).set({ updatedAt: Date.now() }).where(eq(bomProjects.id, id)).run();
    });
    tx();

    return buildProjectDetail(ctx, id);
  });

  // Legacy-compatible full deduct (issues all matched remaining items up to available stock)
  app.post('/api/v1/bom/projects/:id/deduct', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    const items = ctx.db.select().from(bomItems).where(eq(bomItems.projectId, id)).all();
    const now = Date.now();
    let deductedCount = 0;

    const tx = ctx.sqlite.transaction(() => {
      for (const item of items) {
        if (!item.matchedPartId) continue;
        const need = item.perBoard * proj.boardQty;
        const remaining = Math.max(0, need - item.issuedQty);
        if (remaining <= 0) continue;

        const p = ctx.db.select().from(parts).where(eq(parts.id, item.matchedPartId)).get();
        if (!p || p.qty <= 0) continue;

        const actual = Math.min(remaining, p.qty);
        const nextQty = p.qty - actual;
        const nextIssued = item.issuedQty + actual;

        ctx.db.update(parts).set({ qty: nextQty, updatedAt: now }).where(eq(parts.id, p.id)).run();
        ctx.db
          .update(bomItems)
          .set({ issuedQty: nextIssued, picked: nextIssued >= need ? 1 : item.picked })
          .where(eq(bomItems.id, item.id))
          .run();
        ctx.db
          .insert(stockLogs)
          .values({
            id: `log_${nanoid(10)}`,
            partId: p.id,
            delta: -actual,
            qtyAfter: nextQty,
            reason: 'bom_deduct',
            refId: id,
            createdAt: now,
          })
          .run();
        deductedCount++;
      }
      syncProjectStatus(ctx, id);
    });
    tx();

    return { deductedCount, project: buildProjectDetail(ctx, id) };
  });

  // Revert ALL issued items of a project back to stock
  app.post('/api/v1/bom/projects/:id/revert', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    const items = ctx.db.select().from(bomItems).where(eq(bomItems.projectId, id)).all();
    const issuedItems = items.filter((i) => i.issuedQty > 0);
    if (issuedItems.length === 0) {
      return reply.code(409).send({ error: { code: 'NOT_DEDUCTED', message: '该项目暂无已出库项' } });
    }

    const now = Date.now();
    const tx = ctx.sqlite.transaction(() => {
      for (const item of issuedItems) {
        if (item.matchedPartId) {
          const p = ctx.db.select().from(parts).where(eq(parts.id, item.matchedPartId)).get();
          if (p) {
            const nextQty = p.qty + item.issuedQty;
            ctx.db.update(parts).set({ qty: nextQty, updatedAt: now }).where(eq(parts.id, p.id)).run();
            ctx.db
              .insert(stockLogs)
              .values({
                id: `log_${nanoid(10)}`,
                partId: p.id,
                delta: item.issuedQty,
                qtyAfter: nextQty,
                reason: 'bom_revert',
                refId: id,
                createdAt: now,
              })
              .run();
          }
        }
        ctx.db.update(bomItems).set({ issuedQty: 0, picked: 0 }).where(eq(bomItems.id, item.id)).run();
      }
      syncProjectStatus(ctx, id);
    });
    tx();

    return { reverted: true, project: buildProjectDetail(ctx, id) };
  });

  // Export single project shortfall CSV (supports ?scope=all|missing|low&merge=1|0&excludeCart=1|0)
  app.get('/api/v1/bom/projects/:id/shortfall.csv', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = (req.query || {}) as { scope?: string; merge?: string; excludeCart?: string };
    const scope: ShortfallScope =
      q.scope === 'missing' || q.scope === 'low' ? q.scope : 'all';
    const merge = q.merge !== '0' && q.merge !== 'false';
    const excludeCart = q.excludeCart === '1' || q.excludeCart === 'true';

    const detail = buildProjectDetail(ctx, id);
    if (!detail) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    const shortItems = buildShortfallExportRows(detail, scope, merge, excludeCart);
    const header = ['BOM器件', '封装', '位号', '待出需求', '现有库存', '至少补买', '立创编号', '状态', '已加购'];
    const lines = [
      header.join(','),
      ...shortItems.map((i) =>
        [
          `"${i.bomName.replace(/"/g, '""')}"`,
          `"${i.bomPkg.replace(/"/g, '""')}"`,
          `"${i.designators.replace(/"/g, '""')}"`,
          i.remainingQty,
          i.stockQty,
          i.shortfall,
          i.lcscCode,
          i.isMissing ? '库内无' : '库存不足',
          i.inCart ? '是' : '否',
        ].join(',')
      ),
    ];

    const suffix = `${scope === 'all' ? '' : `-${scope}`}${excludeCart ? '-pending' : ''}`;
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="shortfall-${detail.id}${suffix}.csv"`)
      .send('\uFEFF' + lines.join('\n'));
  });

  // Export single project LCSC BOM order CSV (supports ?scope=all|missing|low&merge=1|0&excludeCart=1|0)
  app.get('/api/v1/bom/projects/:id/lcsc-shortfall.csv', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = (req.query || {}) as { scope?: string; merge?: string; excludeCart?: string };
    const scope: ShortfallScope =
      q.scope === 'missing' || q.scope === 'low' ? q.scope : 'all';
    const merge = q.merge !== '0' && q.merge !== 'false';
    const excludeCart = q.excludeCart === '1' || q.excludeCart === 'true';

    const detail = buildProjectDetail(ctx, id);
    if (!detail) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    const shortItems = buildShortfallExportRows(detail, scope, merge, excludeCart);
    const header = ['商品编号', '型号', '封装', '采购数量', '位号'];
    const lines = [
      header.join(','),
      ...shortItems.map((i) =>
        [
          i.lcscCode,
          `"${i.bomName.replace(/"/g, '""')}"`,
          `"${i.bomPkg.replace(/"/g, '""')}"`,
          i.shortfall,
          `"${i.designators.replace(/"/g, '""')}"`,
        ].join(',')
      ),
    ];
    const suffix = `${scope === 'all' ? '' : `-${scope}`}${excludeCart ? '-pending' : ''}`;
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="lcsc-order-${detail.id}${suffix}.csv"`)
      .send('\uFEFF' + lines.join('\n'));
  });

  // Cross-project merged shortfall
  app.post('/api/v1/bom/merge-shortfall', async (req, reply) => {
    const schema = z.object({ projectIds: z.array(z.string().min(1)).min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '请选择至少一个项目' } });
    }
    return computeMergedShortfall(ctx, parsed.data.projectIds);
  });

  // Export merged shortfall CSV (standard or LCSC format)
  app.get('/api/v1/bom/merge-shortfall.csv', async (req, reply) => {
    const { ids, format } = req.query as { ids?: string; format?: string };
    const projectIds = (ids || '').split(',').map((s) => s.trim()).filter(Boolean);
    const res = computeMergedShortfall(ctx, projectIds);

    const isLcsc = format === 'lcsc';
    const header = isLcsc
      ? ['商品编号', '型号', '封装', '采购数量', '涉及项目']
      : ['器件名称', '封装', '总待出需求', '现有库存', '总缺口', '立创编号', '涉及项目'];

    const lines = [
      header.join(','),
      ...res.items.map((item) => {
        const srcTxt = item.sources.map((s) => `${s.projectName}×${s.qty}`).join('; ');
        if (isLcsc) {
          return [
            item.lcscCode,
            `"${item.name.replace(/"/g, '""')}"`,
            `"${item.pkg.replace(/"/g, '""')}"`,
            item.shortfall,
            `"${srcTxt.replace(/"/g, '""')}"`,
          ].join(',');
        }
        return [
          `"${item.name.replace(/"/g, '""')}"`,
          `"${item.pkg.replace(/"/g, '""')}"`,
          item.totalNeed,
          item.stockQty,
          item.shortfall,
          item.lcscCode,
          `"${srcTxt.replace(/"/g, '""')}"`,
        ].join(',');
      }),
    ];

    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header(
        'Content-Disposition',
        `attachment; filename="${isLcsc ? 'lcsc-merged-order' : 'merged-shortfall'}.csv"`
      )
      .send('\uFEFF' + lines.join('\n'));
  });

  // Revision BOM update with Diff (preserves issuedQty & matched mappings)
  app.post('/api/v1/bom/projects/:id/update-bom', async (req, reply) => {
    const { id } = req.params as { id: string };
    const proj = ctx.db.select().from(bomProjects).where(eq(bomProjects.id, id)).get();
    if (!proj) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }

    let filename = proj.filename;
    let buffer: Buffer;
    let nextVersion: string | undefined;

    if (req.isMultipart()) {
      const file = await req.file();
      if (!file) {
        return reply.code(400).send({ error: { code: 'NO_FILE', message: '请选择新版 BOM 文件' } });
      }
      filename = file.filename || proj.filename;
      buffer = await file.toBuffer();
      const verField = file.fields?.version;
      if (verField && 'value' in verField && typeof verField.value === 'string' && verField.value.trim()) {
        nextVersion = verField.value.trim();
      }
    } else {
      const schema = z.object({
        filename: z.string().optional(),
        csvText: z.string().min(1),
        version: z.string().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: 'BOM 内容为空' } });
      }
      filename = parsed.data.filename || proj.filename;
      buffer = Buffer.from(parsed.data.csvText, 'utf8');
      nextVersion = parsed.data.version?.trim() || undefined;
    }

    const newRows = parseBomFile(filename, buffer);
    if (newRows.length === 0) {
      return reply.code(400).send({ error: { code: 'EMPTY_BOM', message: '未能识别有效 BOM 行' } });
    }

    const result = applyBomRevisionUpdate(ctx, id, {
      filename,
      version: nextVersion,
      newRows,
    });
    if (!result) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    return result;
  });

  // List saved BOM match mappings
  app.get('/api/v1/bom/mappings', async () => {
    const rows = ctx.db
      .select()
      .from(bomMatchMappings)
      .orderBy(desc(bomMatchMappings.updatedAt))
      .all();
    const partMap = new Map(ctx.db.select().from(parts).all().map((p) => [p.id, p]));
    const items: BomMappingDTO[] = rows.map((r) => {
      const p = partMap.get(r.partId);
      return {
        id: r.id,
        bomFingerprint: r.bomFingerprint,
        partId: r.partId,
        partName: p?.name ?? '(已删除)',
        partPkg: p?.pkgRaw ?? '',
        hitCount: r.hitCount,
        updatedAt: r.updatedAt,
      };
    });
    return { items };
  });

  // Delete single mapping
  app.delete('/api/v1/bom/mappings/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = ctx.db.select().from(bomMatchMappings).where(eq(bomMatchMappings.id, id)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '映射记录不存在' } });
    }
    ctx.db.delete(bomMatchMappings).where(eq(bomMatchMappings.id, id)).run();
    return { deleted: true, id };
  });

  // Clear all mappings
  app.delete('/api/v1/bom/mappings', async () => {
    ctx.db.delete(bomMatchMappings).run();
    return { cleared: true };
  });
}
