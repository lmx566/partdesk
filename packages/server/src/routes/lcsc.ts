import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  normalizeEngineeringValue,
  parseComponentBarcode,
  type LcscProductDTO,
} from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import { containers, partAttachments, parts } from '../db/schema.js';
import { fetchLcscByCode, searchLcscCatalog } from '../services/lcsc.js';
import { getSettings } from '../services/settings.js';
import { buildPartDto, preparePartNormalization } from './parts.js';

async function downloadImageToUploads(
  ctx: DbContext,
  partId: string,
  imageUrl: string,
  lcscCode: string
): Promise<boolean> {
  if (!imageUrl || !imageUrl.startsWith('http')) return false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(imageUrl, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const ct = res.headers.get('content-type') || 'image/jpeg';
    if (!ct.startsWith('image/')) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 500 || buf.length > 5 * 1024 * 1024) return false;

    const ext = ct.includes('png') ? '.png' : ct.includes('webp') ? '.webp' : '.jpg';
    const attId = `att_${nanoid(10)}`;
    const storageName = `${attId}${ext}`;
    fs.writeFileSync(path.join(ctx.uploadsDir, storageName), buf);

    ctx.db
      .insert(partAttachments)
      .values({
        id: attId,
        partId,
        kind: 'photo',
        filename: `${lcscCode}${ext}`,
        mimeType: ct,
        storagePath: storageName,
        createdAt: Date.now(),
      })
      .run();
    return true;
  } catch {
    return false;
  }
}

async function downloadDatasheetToUploads(
  ctx: DbContext,
  partId: string,
  datasheetUrl: string,
  label: string,
  maxBytes: number
): Promise<{ ok: boolean; reason?: string; attachmentId?: string }> {
  if (!datasheetUrl || !datasheetUrl.startsWith('http')) {
    return { ok: false, reason: '规格书链接无效' };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(datasheetUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 PartDesk/1.0' },
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, reason: `下载失败 (HTTP ${res.status})` };

    const cl = Number(res.headers.get('content-length') || 0);
    if (cl > 0 && cl > maxBytes) {
      return { ok: false, reason: `PDF 超过体积限制 (${Math.round(maxBytes / 1024 / 1024)}MB)` };
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      return { ok: false, reason: `PDF 超过体积限制 (${Math.round(maxBytes / 1024 / 1024)}MB)` };
    }

    // Verify PDF magic header (%PDF-) or PDF content type
    const isPdf = ct.includes('pdf') || buf.subarray(0, 5).toString('ascii') === '%PDF-';
    if (!isPdf) {
      return { ok: false, reason: '目标链接不是 PDF 文件（可能是网页，请直接在线查看）' };
    }

    const attId = `att_${nanoid(10)}`;
    const storageName = `${attId}.pdf`;
    fs.writeFileSync(path.join(ctx.uploadsDir, storageName), buf);

    const safeName = `${(label || 'datasheet').replace(/[^a-zA-Z0-9._-\u4e00-\u9fa5]/g, '_')}.pdf`;
    ctx.db
      .insert(partAttachments)
      .values({
        id: attId,
        partId,
        kind: 'datasheet',
        filename: safeName,
        mimeType: 'application/pdf',
        storagePath: storageName,
        createdAt: Date.now(),
      })
      .run();

    return { ok: true, attachmentId: attId };
  } catch (e) {
    return { ok: false, reason: `下载超时或失败: ${(e as Error).message}` };
  }
}

async function applyLcscProductToPart(
  ctx: DbContext,
  existing: typeof parts.$inferSelect,
  product: LcscProductDTO,
  opts: {
    updateName?: boolean;
    forceImage?: boolean;
    forceDatasheet?: boolean;
    replaceImage?: boolean;
  }
) {
  const settings = getSettings(ctx);
  const code = product.lcscCode.trim().toUpperCase();
  const nextName = opts.updateName && product.name.trim() ? product.name.trim() : existing.name;
  const nextPkgRaw = existing.pkgRaw || product.pkgRaw;
  const nextValRaw = existing.valueRaw || product.valueRaw;
  const nextCat = existing.category === '其他' ? product.category : existing.category;
  // Preserve actual purchase channel & paid unitPrice (PDD/Taobao etc.)
  const nextPrice = existing.unitPrice > 0 ? existing.unitPrice : product.unitPrice;
  const nextDatasheetUrl = product.datasheetUrl || existing.datasheetUrl;

  let prevAliases: string[] = [];
  try {
    const parsed = JSON.parse(existing.aliasesJson || '[]');
    if (Array.isArray(parsed)) prevAliases = parsed.filter((x) => typeof x === 'string');
  } catch {
    prevAliases = [];
  }
  const mergedAliases = new Set(prevAliases);
  if (nextName !== existing.name && existing.name.trim()) {
    mergedAliases.add(existing.name.trim());
  }
  if (product.model && product.model !== nextName) {
    mergedAliases.add(product.model);
  }

  const norm = preparePartNormalization({
    name: nextName,
    category: nextCat,
    valueRaw: nextValRaw,
    pkgRaw: nextPkgRaw,
    aliases: Array.from(mergedAliases),
  });

  ctx.db
    .update(parts)
    .set({
      name: nextName,
      lcscCode: code,
      category: nextCat,
      valueRaw: nextValRaw,
      valueNorm: norm.valueNorm,
      valueUnit: norm.valueUnit,
      pkgRaw: nextPkgRaw,
      pkgNorm: norm.pkgNorm,
      unitPrice: nextPrice,
      datasheetUrl: nextDatasheetUrl,
      aliasesJson: norm.aliasesJson,
      updatedAt: Date.now(),
    })
    .where(eq(parts.id, existing.id))
    .run();

  const existingAtts = ctx.db
    .select()
    .from(partAttachments)
    .where(eq(partAttachments.partId, existing.id))
    .all();

  let downloadedImage = false;
  let downloadedDatasheet = false;

  const hasPhoto = existingAtts.some((a) => a.kind === 'photo');
  if (
    (opts.forceImage ?? settings.autoDownloadImage) &&
    product.imageUrl &&
    (opts.replaceImage || !hasPhoto)
  ) {
    downloadedImage = await downloadImageToUploads(ctx, existing.id, product.imageUrl, code);
  }

  const hasDatasheet = existingAtts.some((a) => a.kind === 'datasheet');
  if (
    (opts.forceDatasheet ?? settings.autoDownloadDatasheet) &&
    nextDatasheetUrl &&
    !hasDatasheet
  ) {
    const res = await downloadDatasheetToUploads(
      ctx,
      existing.id,
      nextDatasheetUrl,
      product.model || code,
      settings.maxDatasheetSizeMb * 1024 * 1024
    );
    downloadedDatasheet = res.ok;
  }

  return { downloadedImage, downloadedDatasheet };
}

async function pickBestLcscMatch(
  existing: typeof parts.$inferSelect
): Promise<LcscProductDTO | null> {
  const savedCode = (existing.lcscCode || '').trim().toUpperCase();
  if (/^C\d{4,9}$/.test(savedCode)) {
    return fetchLcscByCode(savedCode);
  }

  const isPassive =
    existing.category === '电阻' || existing.category === '电容' || existing.category === '电感';
  let query = '';
  if (isPassive && existing.valueRaw) {
    query = `${existing.pkgRaw ? `${existing.pkgRaw} ` : ''}${existing.valueRaw} ${existing.category}`;
  } else {
    const hasPkgInName =
      existing.pkgRaw && existing.name.toLowerCase().includes(existing.pkgRaw.toLowerCase());
    query = `${existing.name}${existing.pkgRaw && !hasPkgInName ? ` ${existing.pkgRaw}` : ''}`.trim();
  }
  if (!query) return null;

  let candidates: LcscProductDTO[] = [];
  try {
    candidates = await searchLcscCatalog(query, 6);
    if (candidates.length === 0 && existing.pkgRaw && !isPassive) {
      candidates = await searchLcscCatalog(existing.name.trim(), 6);
    }
  } catch {
    return null;
  }
  if (candidates.length === 0) return null;

  const modelTokens = (existing.name.match(/[a-zA-Z0-9][a-zA-Z0-9._-]{2,}/g) || []).map((t) =>
    t.toLowerCase()
  );

  let best: { item: LcscProductDTO; score: number } | null = null;
  for (const cand of candidates) {
    let score = 0;

    if (isPassive && existing.valueNorm !== null && existing.valueUnit !== 'NONE') {
      const candVal = normalizeEngineeringValue(cand.valueRaw || cand.name);
      if (
        candVal.valueNorm === null ||
        candVal.valueUnit !== existing.valueUnit ||
        Math.abs(candVal.valueNorm - existing.valueNorm) / Math.max(existing.valueNorm, 1e-9) > 0.02
      ) {
        continue;
      }
      if (existing.pkgNorm && cand.pkgNorm && existing.pkgNorm !== cand.pkgNorm) {
        continue;
      }
      score = 80;
    } else {
      const hay = `${cand.model} ${cand.name}`.toLowerCase();
      const matchedTokens = modelTokens.filter((t) => hay.includes(t));
      if (modelTokens.length > 0) {
        if (matchedTokens.length === 0) continue;
        score += 45 + Math.min(20, matchedTokens.length * 10);
      } else {
        const cleanName = existing.name.trim().toLowerCase();
        if (!cleanName || !hay.includes(cleanName.slice(0, 4))) continue;
        score += 45;
      }

      if (existing.pkgNorm && cand.pkgNorm) {
        score += existing.pkgNorm === cand.pkgNorm ? 30 : -25;
      }
    }

    if (cand.datasheetUrl) score += 10;
    if (cand.imageUrl) score += 5;

    if (score >= 45 && (!best || score > best.score)) {
      best = { item: cand, score };
    }
  }

  return best ? best.item : null;
}

export function registerLcscRoutes(app: FastifyInstance, ctx: DbContext) {
  // Search LCSC / EasyEDA catalog by keyword or C-code
  app.get('/api/v1/lcsc/search', async (req, reply) => {
    const { q, limit } = req.query as { q?: string; limit?: string };
    const keyword = (q || '').trim();
    if (!keyword) {
      return reply
        .code(400)
        .send({ error: { code: 'VALIDATION_ERROR', message: '请输入关键词或立创编号' } });
    }
    try {
      const items = await searchLcscCatalog(keyword, Number(limit) || 8);
      return { items, total: items.length };
    } catch (e) {
      return reply.code(502).send({
        error: { code: 'LCSC_UPSTREAM_ERROR', message: `立创查询失败: ${(e as Error).message}` },
      });
    }
  });

  // Lookup single product by C-code
  app.get('/api/v1/lcsc/product/:code', async (req, reply) => {
    const { code } = req.params as { code: string };
    const item = await fetchLcscByCode(code);
    if (!item) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: `未找到立创器件 ${code}` } });
    }
    return item;
  });

  // Resolve scanned barcode / LCSC bag QR code
  app.post('/api/v1/lcsc/resolve-scan', async (req, reply) => {
    const body = req.body as { raw?: string };
    const raw = (body?.raw || '').trim();
    if (!raw) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '扫码内容为空' } });
    }
    const parsed = parseComponentBarcode(raw);
    let product = null;

    if (parsed.lcscCode) {
      product = await fetchLcscByCode(parsed.lcscCode);
    } else if (parsed.model) {
      try {
        const hits = await searchLcscCatalog(parsed.model, 3);
        product = hits[0] ?? null;
      } catch {
        product = null;
      }
    }

    const existingPart = parsed.lcscCode
      ? ctx.db.select().from(parts).where(eq(parts.lcscCode, parsed.lcscCode)).get() ?? null
      : null;

    return {
      parsed,
      product,
      existingPartId: existingPart?.id ?? null,
      existingPartName: existingPart?.name ?? null,
      existingPartQty: existingPart?.qty ?? null,
    };
  });

  // Sync an existing part with LCSC metadata (respects app_settings auto-download switches)
  app.post('/api/v1/parts/:id/sync-lcsc', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = ctx.db.select().from(parts).where(eq(parts.id, id)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }
    const body = (req.body || {}) as {
      lcscCode?: string;
      updateName?: boolean;
      forceImage?: boolean;
      forceDatasheet?: boolean;
      replaceImage?: boolean;
    };
    const code = (body.lcscCode || existing.lcscCode || '').trim().toUpperCase();
    if (!/^C\d{4,9}$/.test(code)) {
      return reply
        .code(400)
        .send({ error: { code: 'INVALID_CODE', message: '请先填写有效的立创编号（如 C25804）' } });
    }

    const product = await fetchLcscByCode(code);
    if (!product) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: `立创商城未查到 ${code}` } });
    }

    const { downloadedImage, downloadedDatasheet } = await applyLcscProductToPart(
      ctx,
      existing,
      product,
      {
        updateName: body.updateName,
        forceImage: body.forceImage,
        forceDatasheet: body.forceDatasheet,
        replaceImage: body.replaceImage,
      }
    );

    const updated = ctx.db.select().from(parts).where(eq(parts.id, id)).get()!;
    const containerMap = new Map(ctx.db.select().from(containers).all().map((c) => [c.id, c.name]));
    return {
      part: buildPartDto(updated, containerMap),
      lcsc: product,
      downloadedImage,
      downloadedDatasheet,
    };
  });

  // Batch auto-match & enrich parts from any purchase channel with LCSC metadata/photo/datasheet
  app.post('/api/v1/parts/batch-sync-lcsc', async (req, reply) => {
    const body = (req.body || {}) as {
      ids?: string[];
      updateName?: boolean;
      forceImage?: boolean;
      forceDatasheet?: boolean;
    };
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((x) => typeof x === 'string' && x.trim()).slice(0, 40)
      : [];
    if (ids.length === 0) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '请先选择元器件' } });
    }

    let matched = 0;
    let skipped = 0;
    let downloadedImages = 0;
    let downloadedDatasheets = 0;

    for (const partId of ids) {
      const existing = ctx.db.select().from(parts).where(eq(parts.id, partId)).get();
      if (!existing) {
        skipped++;
        continue;
      }
      const product = await pickBestLcscMatch(existing);
      if (!product) {
        skipped++;
        continue;
      }
      const res = await applyLcscProductToPart(ctx, existing, product, {
        updateName: body.updateName ?? false,
        forceImage: body.forceImage,
        forceDatasheet: body.forceDatasheet,
      });
      matched++;
      if (res.downloadedImage) downloadedImages++;
      if (res.downloadedDatasheet) downloadedDatasheets++;
    }

    return {
      total: ids.length,
      matched,
      skipped,
      downloadedImages,
      downloadedDatasheets,
    };
  });

  // On-demand cache a part's online datasheetUrl as local PDF attachment
  app.post('/api/v1/parts/:id/cache-datasheet', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = ctx.db.select().from(parts).where(eq(parts.id, id)).get();
    if (!existing) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '元器件不存在' } });
    }
    const url = existing.datasheetUrl.trim();
    if (!url) {
      return reply.code(400).send({ error: { code: 'NO_DATASHEET', message: '该器件未设置规格书链接' } });
    }
    const settings = getSettings(ctx);
    const res = await downloadDatasheetToUploads(
      ctx,
      id,
      url,
      existing.lcscCode || existing.name,
      settings.maxDatasheetSizeMb * 1024 * 1024
    );
    if (!res.ok) {
      return reply.code(400).send({ error: { code: 'DOWNLOAD_FAILED', message: res.reason || '下载失败' } });
    }
    return { cached: true, attachmentId: res.attachmentId };
  });
}
