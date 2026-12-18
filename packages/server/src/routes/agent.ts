import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  detectEquivQuery,
  normalizePackage,
  valuesEqual,
  type PinoutItem,
  type ValueUnit,
} from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import { bomItems, bomProjects, containers, parts } from '../db/schema.js';
import { matchBomRow } from '../services/bom-matcher.js';
import type { ParsedBomRow } from '../services/bom-parser.js';
import {
  applyBomRevisionUpdate,
  buildProjectDetail,
  loadMappingsMap,
  loadMatchableParts,
} from './bom.js';

const PASSIVE_CATEGORIES = new Set(['电阻', '电容', '电感']);

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function formatLocation(
  containerId: string | null,
  slotCode: string,
  containerMap: Map<string, string>
): string {
  const cname = containerId ? containerMap.get(containerId) || '未分配' : '未分配';
  return slotCode ? `${cname} · ${slotCode}` : cname;
}

function buildCatalogData(
  ctx: DbContext,
  opts: { inStock?: boolean; category?: string; pkg?: string }
) {
  const inStockOnly = opts.inStock ?? true;
  const targetPkg = opts.pkg ? normalizePackage(opts.pkg) : '';
  const targetCat = (opts.category || '').trim();

  const containerMap = new Map(
    ctx.db
      .select()
      .from(containers)
      .all()
      .map((c) => [c.id, c.name])
  );

  let rows = ctx.db.select().from(parts).orderBy(desc(parts.qty)).all();
  if (inStockOnly) rows = rows.filter((r) => r.qty > 0);
  if (targetCat && targetCat !== '全部') rows = rows.filter((r) => r.category === targetCat);
  if (targetPkg) {
    rows = rows.filter((r) => {
      const pn = normalizePackage(r.pkgRaw) || r.pkgNorm;
      return pn === targetPkg;
    });
  }

  const activeParts: Array<{
    id: string;
    name: string;
    category: string;
    value: string;
    pkg: string;
    qty: number;
    lcscCode: string;
    location: string;
    hasPinout: boolean;
    hasDatasheet: boolean;
    note: string;
  }> = [];

  const passiveMap = new Map<
    string,
    {
      category: string;
      pkg: string;
      items: Array<{ id: string; value: string; valueNorm: number | null; qty: number; lcscCode: string; name: string }>;
    }
  >();

  for (const r of rows) {
    const pkgDisp = r.pkgRaw || r.pkgNorm || '-';
    if (PASSIVE_CATEGORIES.has(r.category) && r.valueRaw) {
      const groupKey = `${r.category}::${normalizePackage(r.pkgRaw) || pkgDisp}`;
      if (!passiveMap.has(groupKey)) {
        passiveMap.set(groupKey, {
          category: r.category,
          pkg: normalizePackage(r.pkgRaw) || pkgDisp,
          items: [],
        });
      }
      passiveMap.get(groupKey)!.items.push({
        id: r.id,
        value: r.valueRaw,
        valueNorm: r.valueNorm,
        qty: r.qty,
        lcscCode: r.lcscCode,
        name: r.name,
      });
    } else {
      const pinout = safeJson<PinoutItem[]>(r.pinoutJson, []);
      activeParts.push({
        id: r.id,
        name: r.name,
        category: r.category,
        value: r.valueRaw,
        pkg: pkgDisp,
        qty: r.qty,
        lcscCode: r.lcscCode,
        location: formatLocation(r.containerId, r.slotCode, containerMap),
        hasPinout: pinout.length > 0,
        hasDatasheet: Boolean(r.datasheetUrl),
        note: r.note,
      });
    }
  }

  const passiveGroups = Array.from(passiveMap.values())
    .map((g) => ({
      ...g,
      items: g.items.sort((a, b) => (a.valueNorm ?? 0) - (b.valueNorm ?? 0)),
    }))
    .sort((a, b) => `${a.category}:${a.pkg}`.localeCompare(`${b.category}:${b.pkg}`));

  // Render high-density LLM-friendly compact summary
  const lines: string[] = [];
  lines.push(
    `# PartDesk 现货库存总览（共 ${rows.length} 种，主动/功能件 ${activeParts.length} 种，阻容感 ${rows.length - activeParts.length} 种）`
  );

  if (passiveGroups.length > 0) {
    lines.push('\n## 阻容感（按封装归组）');
    for (const g of passiveGroups) {
      const list = g.items
        .map((i) => `${i.value}(×${i.qty}${i.lcscCode ? `,${i.lcscCode}` : ''})`)
        .join(', ');
      lines.push(`- **${g.pkg} ${g.category}**：${list}`);
    }
  }

  if (activeParts.length > 0) {
    const byCat = new Map<string, typeof activeParts>();
    for (const p of activeParts) {
      if (!byCat.has(p.category)) byCat.set(p.category, []);
      byCat.get(p.category)!.push(p);
    }
    lines.push('\n## 主动器件 / 接插件 / 模块');
    for (const [cat, list] of byCat.entries()) {
      lines.push(`### ${cat} (${list.length})`);
      for (const p of list) {
        const meta = [
          p.pkg !== '-' ? p.pkg : '',
          p.value,
          `×${p.qty}`,
          p.lcscCode || '无立创号',
          p.hasPinout ? '含引脚表' : '',
          p.note ? `备注:${p.note.slice(0, 40)}` : '',
        ]
          .filter(Boolean)
          .join(' | ');
        lines.push(`- [${p.id}] **${p.name}** (${meta})`);
      }
    }
  }

  return {
    total: rows.length,
    inStockOnly,
    passiveGroups,
    activeParts,
    compactText: lines.join('\n'),
  };
}

function searchInventoryForAgent(
  ctx: DbContext,
  opts: {
    q?: string;
    category?: string;
    pkg?: string;
    inStock?: boolean;
    minQty?: number;
    limit?: number;
  }
) {
  const q = (opts.q || '').trim();
  const inStockOnly = opts.inStock ?? true;
  const minQty = opts.minQty ?? (inStockOnly ? 1 : 0);
  const limit = Math.min(50, Math.max(1, opts.limit ?? 20));
  const targetPkg = opts.pkg ? normalizePackage(opts.pkg) : '';
  const targetCat = (opts.category || '').trim();

  const containerMap = new Map(
    ctx.db
      .select()
      .from(containers)
      .all()
      .map((c) => [c.id, c.name])
  );

  let rows = ctx.db.select().from(parts).orderBy(desc(parts.qty)).all();
  if (minQty > 0) rows = rows.filter((r) => r.qty >= minQty);
  if (targetCat && targetCat !== '全部') rows = rows.filter((r) => r.category === targetCat);
  if (targetPkg) {
    rows = rows.filter((r) => (normalizePackage(r.pkgRaw) || r.pkgNorm) === targetPkg);
  }

  const equiv = q ? detectEquivQuery(q) : null;
  if (q) {
    const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
    const queryPkg = normalizePackage(q);
    rows = rows.filter((r) => {
      if (
        equiv &&
        valuesEqual(r.valueNorm, r.valueUnit as ValueUnit, equiv.norm.valueNorm, equiv.norm.valueUnit)
      ) {
        const remaining = tokens.filter((t) => !equiv.norm.aliases.includes(t) && t !== q.toLowerCase());
        if (remaining.length === 0) return true;
        const hay = `${r.name} ${r.pkgRaw} ${r.pkgNorm} ${r.category} ${r.lcscCode}`.toLowerCase();
        return remaining.every((t) => hay.includes(t));
      }

      const freshPkg = (normalizePackage(r.pkgRaw) || r.pkgNorm).toLowerCase();
      const hay = [
        r.name,
        r.category,
        r.valueRaw,
        r.pkgRaw,
        freshPkg,
        r.lcscCode,
        r.note,
        r.aliasesJson,
      ]
        .join(' ')
        .toLowerCase();

      if (queryPkg && queryPkg.length >= 4 && freshPkg === queryPkg.toLowerCase()) {
        return true;
      }
      return tokens.every((t) => hay.includes(t));
    });
  }

  const items = rows.slice(0, limit).map((r) => {
    const pinout = safeJson<PinoutItem[]>(r.pinoutJson, []);
    return {
      id: r.id,
      name: r.name,
      category: r.category,
      value: r.valueRaw,
      pkg: r.pkgRaw || r.pkgNorm,
      pkgNorm: normalizePackage(r.pkgRaw) || r.pkgNorm,
      qty: r.qty,
      lcscCode: r.lcscCode,
      location: formatLocation(r.containerId, r.slotCode, containerMap),
      datasheetUrl: r.datasheetUrl,
      hasPinout: pinout.length > 0,
      note: r.note,
    };
  });

  return {
    total: rows.length,
    equivHint: equiv?.hint ?? null,
    items,
  };
}

const checkBomSchema = z.object({
  boards: z.coerce.number().int().min(1).max(1000).default(1),
  items: z
    .array(
      z.object({
        name: z.string().min(1),
        value: z.string().optional().default(''),
        pkg: z.string().optional().default(''),
        qty: z.coerce.number().int().min(1).optional().default(1),
        lcscCode: z.string().optional().default(''),
        designators: z.string().optional().default(''),
        mfgPart: z.string().optional().default(''),
      })
    )
    .min(1)
    .max(300),
});

function checkBomForAgent(ctx: DbContext, input: z.infer<typeof checkBomSchema>) {
  const allParts = loadMatchableParts(ctx);
  const partMap = new Map(allParts.map((p) => [p.id, p]));
  const mappings = loadMappingsMap(ctx);

  const readyLcscSet = new Set<string>();
  let inStock = 0;
  let lowStock = 0;
  let substitute = 0;
  let missing = 0;

  const results = input.items.map((reqItem) => {
    const needQty = reqItem.qty * input.boards;
    const row: ParsedBomRow = {
      bomName: reqItem.name.trim(),
      bomValue: (reqItem.value || '').trim(),
      bomPkg: (reqItem.pkg || '').trim(),
      bomLcsc: (reqItem.lcscCode || '').trim().toUpperCase(),
      mfgPart: (reqItem.mfgPart || '').trim(),
      designators: (reqItem.designators || '').trim(),
      perBoard: reqItem.qty,
    };

    const m = matchBomRow(row, allParts, mappings);
    const matched = m.matchedPartId ? partMap.get(m.matchedPartId) ?? null : null;

    if (matched && matched.qty >= needQty) {
      inStock++;
      if (matched.lcscCode) readyLcscSet.add(matched.lcscCode);
      return {
        request: { name: row.bomName, pkg: row.bomPkg, value: row.bomValue, needQty },
        status: 'in_stock' as const,
        matchType: m.matchType,
        matchNote: m.matchNote,
        part: {
          id: matched.id,
          name: matched.name,
          pkg: matched.pkgRaw || matched.pkgNorm,
          value: matched.valueRaw,
          qty: matched.qty,
          lcscCode: matched.lcscCode,
        },
        shortfall: 0,
        substitutes: [],
      };
    }

    if (matched && matched.qty < needQty) {
      lowStock++;
      if (matched.lcscCode) readyLcscSet.add(matched.lcscCode);
      return {
        request: { name: row.bomName, pkg: row.bomPkg, value: row.bomValue, needQty },
        status: 'low_stock' as const,
        matchType: m.matchType,
        matchNote: m.matchNote,
        part: {
          id: matched.id,
          name: matched.name,
          pkg: matched.pkgRaw || matched.pkgNorm,
          value: matched.valueRaw,
          qty: matched.qty,
          lcscCode: matched.lcscCode,
        },
        shortfall: needQty - matched.qty,
        substitutes: [],
      };
    }

    const inStockCands = m.candidates
      .map((c) => {
        const p = partMap.get(c.partId);
        if (!p || p.qty <= 0) return null;
        return {
          id: p.id,
          name: p.name,
          pkg: p.pkgRaw || p.pkgNorm,
          value: p.valueRaw,
          qty: p.qty,
          lcscCode: p.lcscCode,
          reason: c.reason,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    if (inStockCands.length > 0) {
      substitute++;
      return {
        request: { name: row.bomName, pkg: row.bomPkg, value: row.bomValue, needQty },
        status: 'substitute' as const,
        matchType: m.matchType,
        matchNote: m.matchNote,
        part: null,
        shortfall: needQty,
        substitutes: inStockCands,
      };
    }

    missing++;
    return {
      request: { name: row.bomName, pkg: row.bomPkg, value: row.bomValue, needQty },
      status: 'missing' as const,
      matchType: 'missing' as const,
      matchNote: '',
      part: null,
      shortfall: needQty,
      substitutes: [],
    };
  });

  return {
    boards: input.boards,
    summary: {
      total: results.length,
      inStock,
      lowStock,
      substitute,
      missing,
    },
    readyLcscCodes: Array.from(readyLcscSet),
    items: results,
  };
}

function getPartDetailForAgent(ctx: DbContext, id: string) {
  const row = ctx.db.select().from(parts).where(eq(parts.id, id)).get();
  if (!row) return null;
  const containerMap = new Map(
    ctx.db
      .select()
      .from(containers)
      .all()
      .map((c) => [c.id, c.name])
  );
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    value: row.valueRaw,
    pkg: row.pkgRaw || row.pkgNorm,
    pkgNorm: normalizePackage(row.pkgRaw) || row.pkgNorm,
    qty: row.qty,
    minQty: row.minQty,
    unitPrice: row.unitPrice,
    channel: row.channel,
    lcscCode: row.lcscCode,
    location: formatLocation(row.containerId, row.slotCode, containerMap),
    datasheetUrl: row.datasheetUrl,
    note: row.note,
    pinout: safeJson<PinoutItem[]>(row.pinoutJson, []),
    aliases: safeJson<string[]>(row.aliasesJson, []),
  };
}

const syncBomSchema = z.object({
  name: z.string().min(1).max(120),
  version: z.string().max(32).optional().default('v1.0'),
  note: z.string().max(500).optional().default(''),
  boardQty: z.coerce.number().int().min(1).max(1000).optional().default(1),
  items: z
    .array(
      z.object({
        bomName: z.string().min(1),
        bomValue: z.string().optional().default(''),
        bomPkg: z.string().optional().default(''),
        designators: z.string().optional().default(''),
        perBoard: z.coerce.number().int().min(1).optional().default(1),
        bomLcsc: z.string().optional().default(''),
        mfgPart: z.string().optional().default(''),
      })
    )
    .min(1)
    .max(500),
});

function createBomProjectFromAgent(ctx: DbContext, input: z.infer<typeof syncBomSchema>) {
  const allParts = loadMatchableParts(ctx);
  const partMap = new Map(allParts.map((p) => [p.id, p]));
  const mappings = loadMappingsMap(ctx);
  const projectId = `bom_${nanoid(10)}`;
  const now = Date.now();

  let okCount = 0;
  let lowCount = 0;
  let missingCount = 0;

  const tx = ctx.sqlite.transaction(() => {
    ctx.db
      .insert(bomProjects)
      .values({
        id: projectId,
        name: input.name.trim(),
        filename: `${input.name.trim()}.json`,
        version: input.version.trim() || 'v1.0',
        note: input.note.trim(),
        boardQty: input.boardQty,
        status: 'preparing',
        archived: 0,
        createdAt: now,
        updatedAt: now,
        deductedAt: null,
      })
      .run();

    for (const item of input.items) {
      const parsedRow: ParsedBomRow = {
        bomName: item.bomName.trim(),
        bomValue: item.bomValue.trim(),
        bomPkg: item.bomPkg.trim(),
        bomLcsc: item.bomLcsc.trim().toUpperCase(),
        mfgPart: item.mfgPart.trim(),
        designators: item.designators.trim(),
        perBoard: item.perBoard,
      };
      const m = matchBomRow(parsedRow, allParts, mappings);
      const matched = m.matchedPartId ? partMap.get(m.matchedPartId) ?? null : null;
      const needQty = parsedRow.perBoard * input.boardQty;

      if (matched && matched.qty >= needQty) okCount++;
      else if (matched) lowCount++;
      else missingCount++;

      ctx.db
        .insert(bomItems)
        .values({
          id: `bi_${nanoid(10)}`,
          projectId,
          designators: parsedRow.designators,
          bomName: parsedRow.bomName,
          bomValue: parsedRow.bomValue,
          bomPkg: parsedRow.bomPkg,
          bomLcsc: parsedRow.bomLcsc,
          perBoard: parsedRow.perBoard,
          issuedQty: 0,
          matchedPartId: m.matchedPartId,
          matchType: m.matchType,
          matchNote: m.matchNote,
          candidateIdsJson: JSON.stringify(m.candidates),
          picked: 0,
        })
        .run();
    }
  });
  tx();

  return {
    projectId,
    name: input.name.trim(),
    version: input.version.trim() || 'v1.0',
    boardQty: input.boardQty,
    itemCount: input.items.length,
    kpis: {
      total: input.items.length,
      issued: 0,
      ok: okCount,
      low: lowCount,
      missing: missingCount,
    },
  };
}

function listBomProjectsForAgent(
  ctx: DbContext,
  archived: 'false' | 'true' | 'all' = 'false'
) {
  let rows = ctx.db.select().from(bomProjects).orderBy(desc(bomProjects.updatedAt)).all();
  if (archived === 'false') rows = rows.filter((r) => !r.archived);
  else if (archived === 'true') rows = rows.filter((r) => Boolean(r.archived));

  const items = rows
    .map((p) => {
      const detail = buildProjectDetail(ctx, p.id);
      if (!detail) return null;
      return {
        id: detail.id,
        name: detail.name,
        version: detail.version,
        status: detail.status,
        archived: detail.archived,
        boardQty: detail.boardQty,
        itemCount: detail.itemCount,
        issuedItemCount: detail.issuedItemCount,
        shortfallItemCount: detail.shortfallItemCount,
        kpis: detail.kpis,
        note: detail.note,
        updatedAt: detail.updatedAt,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  return { total: items.length, items };
}

const updateBomSchema = z.object({
  version: z.string().max(32).optional(),
  filename: z.string().max(200).optional(),
  items: z
    .array(
      z.object({
        bomName: z.string().min(1),
        bomValue: z.string().optional().default(''),
        bomPkg: z.string().optional().default(''),
        designators: z.string().optional().default(''),
        perBoard: z.coerce.number().int().min(1).optional().default(1),
        bomLcsc: z.string().optional().default(''),
        mfgPart: z.string().optional().default(''),
      })
    )
    .min(1)
    .max(500),
});

function updateBomProjectFromAgent(
  ctx: DbContext,
  projectId: string,
  input: z.infer<typeof updateBomSchema>
) {
  const newRows: ParsedBomRow[] = input.items.map((item) => ({
    bomName: item.bomName.trim(),
    bomValue: item.bomValue.trim(),
    bomPkg: item.bomPkg.trim(),
    bomLcsc: item.bomLcsc.trim().toUpperCase(),
    mfgPart: item.mfgPart.trim(),
    designators: item.designators.trim(),
    perBoard: item.perBoard,
  }));

  const res = applyBomRevisionUpdate(ctx, projectId, {
    filename: input.filename,
    version: input.version,
    newRows,
  });
  if (!res) return null;

  return {
    diff: res.diff,
    project: {
      projectId: res.project.id,
      name: res.project.name,
      version: res.project.version,
      boardQty: res.project.boardQty,
      itemCount: res.project.itemCount,
      kpis: res.project.kpis,
    },
  };
}

// ==================== MCP Tool Definitions (Streamable HTTP JSON-RPC 2.0) ====================
const MCP_TOOLS = [
  {
    name: 'partdesk_catalog',
    description:
      'Get a compact in-stock inventory catalog from PartDesk grouped by passive packages and active components (with LCSC C-codes and quantities). Call this FIRST before deciding circuit architecture or component selection so you prioritize parts already on hand.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        inStock: {
          type: 'boolean',
          description: 'Only include parts with qty > 0 (default true).',
        },
        category: {
          type: 'string',
          description:
            'Optional category filter: 电阻, 电容, 电感, 芯片 IC, 二极管/LED, MOS/三极管, 接插件, 模块, 其他.',
        },
        pkg: {
          type: 'string',
          description: 'Optional footprint filter (e.g. 0603, SOT-23, SOP-8, TYPE-C-16P).',
        },
      },
    },
  },
  {
    name: 'partdesk_search',
    description:
      'Search PartDesk inventory by model, keyword, footprint, or engineering value (supports automatic equivalence like 100nF=0.1uF=104 and 50mΩ=0.05Ω). Returns matching parts with LCSC C-codes and stock quantities.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Search query (e.g. "100nF", "AMS1117", "50mΩ", "Type-C").' },
        category: { type: 'string', description: 'Optional category filter.' },
        pkg: { type: 'string', description: 'Optional package/footprint filter (e.g. 0603, 2512, SMA).' },
        inStock: { type: 'boolean', description: 'Only return parts with qty > 0 (default true).' },
        minQty: { type: 'number', description: 'Minimum required stock quantity.' },
        limit: { type: 'number', description: 'Maximum results (default 20, max 50).' },
      },
    },
  },
  {
    name: 'partdesk_check_bom',
    description:
      'Batch-check a candidate list of schematic components against PartDesk inventory before placing parts in EDA. Returns per-item status (in_stock / low_stock / substitute / missing), verified LCSC C-codes (readyLcscCodes), and in-stock package substitution suggestions.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      required: ['items'],
      properties: {
        boards: { type: 'number', description: 'Planned board quantity (default 1).' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string', description: 'Component name or value (e.g. "10kΩ", "AMS1117-3.3").' },
              value: { type: 'string', description: 'Optional value string.' },
              pkg: { type: 'string', description: 'Footprint/package (e.g. "0603", "SOT-89").' },
              qty: { type: 'number', description: 'Quantity per board (default 1).' },
              lcscCode: { type: 'string', description: 'Optional LCSC C-code if already known.' },
              designators: { type: 'string', description: 'Optional designators (e.g. "R1,R2").' },
            },
          },
        },
      },
    },
  },
  {
    name: 'partdesk_part_detail',
    description:
      'Get full details of a specific PartDesk component by ID, including pinout table, user notes/caveats, datasheetUrl, LCSC C-code, and physical storage location.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'PartDesk part ID (e.g. "prt_xxxxxxxxxx").' },
      },
    },
  },
  {
    name: 'partdesk_sync_bom',
    description:
      'Create a BOM project in PartDesk from a finished schematic BOM so the user can pick parts and export shortfall lists. Does NOT deduct inventory. ONLY call this after the user explicitly confirms.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['name', 'items'],
      properties: {
        name: { type: 'string', description: 'Project name.' },
        version: { type: 'string', description: 'Version label (default "v1.0").' },
        note: { type: 'string', description: 'Optional project note.' },
        boardQty: { type: 'number', description: 'Planned board quantity (default 1).' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['bomName'],
            properties: {
              bomName: { type: 'string' },
              bomValue: { type: 'string' },
              bomPkg: { type: 'string' },
              designators: { type: 'string' },
              perBoard: { type: 'number' },
              bomLcsc: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'partdesk_list_boms',
    description:
      'List existing BOM projects in PartDesk (id, name, version, status, boardQty, itemCount, issuedItemCount, shortfallItemCount). Call this before partdesk_update_bom so you know the exact projectId to update.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        archived: {
          type: 'string',
          enum: ['false', 'true', 'all'],
          description: 'Filter by archive status (default "false" for active projects).',
        },
      },
    },
  },
  {
    name: 'partdesk_update_bom',
    description:
      'Update an existing PartDesk BOM project after a schematic revision. Preserves issuedQty and matched inventory bindings, auto-reverts stock for removed already-issued items, auto-bumps version if omitted, and returns a detailed diff (+added / ~changed / -removed). ONLY call this after the user explicitly confirms.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['projectId', 'items'],
      properties: {
        projectId: { type: 'string', description: 'Existing PartDesk BOM project ID (e.g. "bom_xxxxxxxxxx").' },
        version: { type: 'string', description: 'Optional new version label (auto-bumps e.g. v1.0 -> v1.1 if omitted).' },
        filename: { type: 'string', description: 'Optional source filename.' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['bomName'],
            properties: {
              bomName: { type: 'string' },
              bomValue: { type: 'string' },
              bomPkg: { type: 'string' },
              designators: { type: 'string' },
              perBoard: { type: 'number' },
              bomLcsc: { type: 'string' },
              mfgPart: { type: 'string' },
            },
          },
        },
      },
    },
  },
];

export function registerAgentRoutes(app: FastifyInstance, ctx: DbContext) {
  // 1. Compact in-stock catalog overview for AI circuit architecture planning
  app.get('/api/v1/agent/catalog', async (req) => {
    const q = (req.query || {}) as { inStock?: string; category?: string; pkg?: string };
    return buildCatalogData(ctx, {
      inStock: q.inStock === 'false' ? false : true,
      category: q.category,
      pkg: q.pkg,
    });
  });

  // 2. Targeted stock search with engineering equivalence & normalized footprint filter
  app.get('/api/v1/agent/search', async (req) => {
    const q = (req.query || {}) as {
      q?: string;
      category?: string;
      pkg?: string;
      inStock?: string;
      minQty?: string;
      limit?: string;
    };
    return searchInventoryForAgent(ctx, {
      q: q.q,
      category: q.category,
      pkg: q.pkg,
      inStock: q.inStock === 'false' ? false : true,
      minQty: q.minQty !== undefined ? Number(q.minQty) : undefined,
      limit: q.limit !== undefined ? Number(q.limit) : undefined,
    });
  });

  // 3. Batch pre-check candidate BOM items against inventory (with substitution suggestions)
  app.post('/api/v1/agent/check-bom', async (req, reply) => {
    const parsed = checkBomSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'BOM 校验参数无效', details: parsed.error.flatten() },
      });
    }
    return checkBomForAgent(ctx, parsed.data);
  });

  // 4. Single part detail (pinout, notes, datasheetUrl, physical location)
  app.get('/api/v1/agent/part/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const detail = getPartDetailForAgent(ctx, id);
    if (!detail) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }
    return detail;
  });

  // 5. Push a finished BOM into PartDesk to create a BOM project (never deducts stock)
  app.post('/api/v1/agent/sync-bom', async (req, reply) => {
    const parsed = syncBomSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'BOM 同步参数无效', details: parsed.error.flatten() },
      });
    }
    const created = createBomProjectFromAgent(ctx, parsed.data);
    return reply.code(201).send(created);
  });

  // 5b. List existing BOM projects (for AI to pick projectId before update-bom)
  app.get('/api/v1/agent/boms', async (req) => {
    const q = (req.query || {}) as { archived?: string };
    const archived = q.archived === 'true' || q.archived === 'all' ? q.archived : 'false';
    return listBomProjectsForAgent(ctx, archived);
  });

  // 5c. Revision update an existing BOM project (preserves issuedQty, reverts removed issued items)
  app.post('/api/v1/agent/boms/:id/update-bom', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = updateBomSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'BOM 改版参数无效', details: parsed.error.flatten() },
      });
    }
    const updated = updateBomProjectFromAgent(ctx, id, parsed.data);
    if (!updated) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'BOM 项目不存在' } });
    }
    return updated;
  });

  // 6. Standard Streamable HTTP MCP Endpoint (/mcp) — zero external dependencies
  app.get('/mcp', async () => ({
    name: 'partdesk',
    version: '1.0.0',
    transport: 'streamable-http',
    endpoint: '/mcp',
    tools: MCP_TOOLS.map((t) => t.name),
  }));

  app.delete('/mcp', async (_req, reply) => reply.code(204).send());

  app.post('/mcp', async (req, reply) => {
    const body = req.body as {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: Record<string, unknown>;
    };

    if (!body || body.jsonrpc !== '2.0' || !body.method) {
      return reply.code(400).send({
        jsonrpc: '2.0',
        id: body?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      });
    }

    // Notifications (no id) -> 202 Accepted
    if (body.id === undefined) {
      return reply.code(202).send();
    }

    const ok = (result: unknown) => ({
      jsonrpc: '2.0',
      id: body.id,
      result,
    });
    const fail = (code: number, message: string) => ({
      jsonrpc: '2.0',
      id: body.id,
      error: { code, message },
    });

    if (body.method === 'initialize') {
      const clientProto =
        typeof body.params?.protocolVersion === 'string'
          ? body.params.protocolVersion
          : '2025-03-26';
      return ok({
        protocolVersion: clientProto,
        capabilities: { tools: {} },
        serverInfo: { name: 'partdesk', version: '1.0.0' },
      });
    }

    if (body.method === 'ping') {
      return ok({});
    }

    if (body.method === 'tools/list') {
      return ok({ tools: MCP_TOOLS });
    }

    if (body.method === 'tools/call') {
      const toolName = String(body.params?.name || '');
      const args = (body.params?.arguments || {}) as Record<string, unknown>;

      try {
        if (toolName === 'partdesk_catalog') {
          const res = buildCatalogData(ctx, {
            inStock: args.inStock === false ? false : true,
            category: typeof args.category === 'string' ? args.category : undefined,
            pkg: typeof args.pkg === 'string' ? args.pkg : undefined,
          });
          return ok({
            content: [{ type: 'text', text: res.compactText }],
            structuredContent: res,
          });
        }

        if (toolName === 'partdesk_search') {
          const res = searchInventoryForAgent(ctx, {
            q: typeof args.q === 'string' ? args.q : undefined,
            category: typeof args.category === 'string' ? args.category : undefined,
            pkg: typeof args.pkg === 'string' ? args.pkg : undefined,
            inStock: args.inStock === false ? false : true,
            minQty: typeof args.minQty === 'number' ? args.minQty : undefined,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          });
          return ok({
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
            structuredContent: res,
          });
        }

        if (toolName === 'partdesk_check_bom') {
          const parsed = checkBomSchema.safeParse(args);
          if (!parsed.success) {
            return ok({
              isError: true,
              content: [{ type: 'text', text: `参数校验失败: ${parsed.error.message}` }],
            });
          }
          const res = checkBomForAgent(ctx, parsed.data);
          return ok({
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
            structuredContent: res,
          });
        }

        if (toolName === 'partdesk_part_detail') {
          const id = String(args.id || '').trim();
          const detail = id ? getPartDetailForAgent(ctx, id) : null;
          if (!detail) {
            return ok({
              isError: true,
              content: [{ type: 'text', text: `未找到器件: ${id}` }],
            });
          }
          return ok({
            content: [{ type: 'text', text: JSON.stringify(detail, null, 2) }],
            structuredContent: detail,
          });
        }

        if (toolName === 'partdesk_sync_bom') {
          const parsed = syncBomSchema.safeParse(args);
          if (!parsed.success) {
            return ok({
              isError: true,
              content: [{ type: 'text', text: `参数校验失败: ${parsed.error.message}` }],
            });
          }
          const created = createBomProjectFromAgent(ctx, parsed.data);
          return ok({
            content: [{ type: 'text', text: JSON.stringify(created, null, 2) }],
            structuredContent: created,
          });
        }

        if (toolName === 'partdesk_list_boms') {
          const archived =
            args.archived === 'true' || args.archived === 'all' ? args.archived : 'false';
          const res = listBomProjectsForAgent(ctx, archived);
          return ok({
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
            structuredContent: res,
          });
        }

        if (toolName === 'partdesk_update_bom') {
          const projectId = String(args.projectId || '').trim();
          if (!projectId) {
            return ok({
              isError: true,
              content: [{ type: 'text', text: '缺少 projectId 参数' }],
            });
          }
          const parsed = updateBomSchema.safeParse(args);
          if (!parsed.success) {
            return ok({
              isError: true,
              content: [{ type: 'text', text: `参数校验失败: ${parsed.error.message}` }],
            });
          }
          const updated = updateBomProjectFromAgent(ctx, projectId, parsed.data);
          if (!updated) {
            return ok({
              isError: true,
              content: [{ type: 'text', text: `未找到 BOM 项目: ${projectId}` }],
            });
          }
          return ok({
            content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }],
            structuredContent: updated,
          });
        }

        return fail(-32601, `Unknown tool: ${toolName}`);
      } catch (e) {
        return ok({
          isError: true,
          content: [{ type: 'text', text: (e as Error).message || '工具执行失败' }],
        });
      }
    }

    return fail(-32601, `Method not found: ${body.method}`);
  });
}
