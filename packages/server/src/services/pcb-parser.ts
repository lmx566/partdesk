import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import iconv from 'iconv-lite';
import JSZip from 'jszip';
import pcbStackup from 'pcb-stackup';
import type { PcbPlacementDTO } from '@partdesk/shared';

function decodeTextBuffer(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return iconv.decode(buf, 'utf16-le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return iconv.decode(buf, 'utf16-be');
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  const utf8 = buf.toString('utf8');
  if (utf8.includes('\uFFFD')) {
    return iconv.decode(buf, 'gbk');
  }
  return utf8;
}

function parseCoordValue(raw: string, headerHint: string): number | null {
  const s = (raw || '').trim();
  if (!s) return null;
  const isMil = /mil\b/i.test(s) || /\(mil\)/i.test(headerHint);
  const isInch = /in(?:ch)?\b/i.test(s) || /\(in\)/i.test(headerHint);
  const numStr = s.replace(/[^\d.+-eE]/g, '');
  const n = Number(numStr);
  if (!Number.isFinite(n)) return null;
  if (isMil) return Number((n * 0.0254).toFixed(4));
  if (isInch) return Number((n * 25.4).toFixed(4));
  return Number(n.toFixed(4));
}

function parseRotation(raw: string): number {
  const s = (raw || '').trim().replace(/[^\d.+-]/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function parseLayer(raw: string): 'top' | 'bottom' {
  const s = (raw || '').trim().toLowerCase();
  if (
    s.startsWith('b') ||
    s.includes('bot') ||
    s.includes('底') ||
    s.includes('背') ||
    s.includes('back')
  ) {
    return 'bottom';
  }
  return 'top';
}

function findCol(headers: string[], aliases: string[]): number {
  const lower = headers.map((h) => h.trim().toLowerCase());
  for (const a of aliases) {
    const idx = lower.indexOf(a);
    if (idx !== -1) return idx;
  }
  for (const a of aliases) {
    const idx = lower.findIndex((h) => h.includes(a));
    if (idx !== -1) return idx;
  }
  return -1;
}

export function parseCplFile(filename: string, buffer: Buffer): PcbPlacementDTO[] {
  const lowerName = filename.toLowerCase();
  let matrix: string[][] = [];

  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const firstSheet = wb.SheetNames[0];
    if (!firstSheet) return [];
    const sheet = wb.Sheets[firstSheet];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
    matrix = rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : []));
  } else {
    const text = decodeTextBuffer(buffer);
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: true });
    matrix = parsed.data.map((r) => r.map((c) => String(c ?? '')));
  }

  if (matrix.length < 2) return [];

  // Find header row (EasyEDA CPL sometimes has 1-2 comment lines before header)
  let headerIdx = 0;
  for (let i = 0; i < Math.min(10, matrix.length); i++) {
    const rowLower = matrix[i].map((c) => c.trim().toLowerCase());
    const hasDes = rowLower.some((c) =>
      ['designator', '位号', 'ref', 'reference', 'refdes'].some((a) => c.includes(a))
    );
    const hasX = rowLower.some((c) =>
      ['mid x', 'center-x', 'posx', 'ref x', '中心x', 'x坐标'].some((a) => c.includes(a)) ||
      c === 'x'
    );
    if (hasDes && hasX) {
      headerIdx = i;
      break;
    }
  }

  const headers = matrix[headerIdx];
  const desIdx = findCol(headers, ['designator', '位号', 'refdes', 'reference', 'ref']);
  const xIdx = findCol(headers, [
    'mid x',
    'center-x(mm)',
    'center-x',
    '中心x',
    'posx',
    'pos x',
    'ref x',
    'x坐标',
    'x',
  ]);
  const yIdx = findCol(headers, [
    'mid y',
    'center-y(mm)',
    'center-y',
    '中心y',
    'posy',
    'pos y',
    'ref y',
    'y坐标',
    'y',
  ]);
  const layerIdx = findCol(headers, ['layer', '层', 'side', 'tb', 't/b']);
  const rotIdx = findCol(headers, ['rotation', '旋转', 'rot', '角度', 'angle']);
  const pkgIdx = findCol(headers, ['footprint', 'package', '封装']);
  const nameIdx = findCol(headers, ['comment', 'name', 'value', '型号', '名称', '器件', 'val']);

  if (desIdx === -1 || xIdx === -1 || yIdx === -1) return [];

  const xHeader = headers[xIdx] || '';
  const yHeader = headers[yIdx] || '';
  const result: PcbPlacementDTO[] = [];
  const seen = new Set<string>();

  for (let i = headerIdx + 1; i < matrix.length; i++) {
    const row = matrix[i];
    if (!row || row.every((c) => !c.trim())) continue;
    const designator = (row[desIdx] || '').trim();
    if (!designator || seen.has(designator.toUpperCase())) continue;

    const x = parseCoordValue(row[xIdx] || '', xHeader);
    const y = parseCoordValue(row[yIdx] || '', yHeader);
    if (x === null || y === null) continue;

    seen.add(designator.toUpperCase());
    result.push({
      designator,
      name: nameIdx >= 0 ? (row[nameIdx] || '').trim() : '',
      pkg: pkgIdx >= 0 ? (row[pkgIdx] || '').trim() : '',
      x,
      y,
      rotation: rotIdx >= 0 ? parseRotation(row[rotIdx] || '') : 0,
      layer: layerIdx >= 0 ? parseLayer(row[layerIdx] || '') : 'top',
    });
  }

  return result;
}

export interface ParsedGerberResult {
  topSvg: string;
  bottomSvg: string;
  minX: number;
  minY: number;
  width: number;
  height: number;
  layerCount: number;
}

const GERBER_EXT_RE =
  /\.(gbr|gtl|gbl|gts|gbs|gto|gbo|gtp|gbp|gko|gm\d+|g\d+|drl|xln|txt|pho|art|ger)$/i;

export async function parseGerberZip(buffer: Buffer): Promise<ParsedGerberResult> {
  const zip = await JSZip.loadAsync(buffer);
  const layers: Array<{ filename: string; gerber: string }> = [];

  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const base = path.basename(entryPath);
    if (!base || base.startsWith('.') || entryPath.includes('__MACOSX')) continue;
    // Skip obvious non-Gerber files in JLCPCB ZIP (e.g. BOM/CPL CSV or readme PDF)
    if (/\.(csv|xlsx|xls|pdf|png|jpg|jpeg|zip|json|md|html)$/i.test(base)) continue;
    if (!GERBER_EXT_RE.test(base)) continue;

    const content = await entry.async('string');
    if (!content.trim()) continue;
    // Filter out plain-text readme/info files masquerading as .txt (keep Excellon drill .txt)
    if (
      base.toLowerCase().endsWith('.txt') &&
      !content.includes('M48') &&
      !content.includes('T01') &&
      !content.includes('T1') &&
      !content.includes('%FSLA')
    ) {
      continue;
    }

    layers.push({ filename: base, gerber: content });
  }

  if (layers.length === 0) {
    throw new Error('压缩包中未识别到有效的 Gerber / 钻孔文件');
  }

  const stackup = await pcbStackup(layers);
  const side = stackup.top?.width > 0 ? stackup.top : stackup.bottom;
  if (!side || !side.width || !side.height) {
    throw new Error('Gerber 解析未能确定 PCB 板尺寸');
  }

  const unitToMm = side.units === 'in' ? 25.4 : 1;
  const [vbX, vbY] = side.viewBox;
  // pcb-stackup viewBox uses 1000 SVG units per physical unit (mm or inch)
  const minX = Number(((vbX / 1000) * unitToMm).toFixed(4));
  const minY = Number(((vbY / 1000) * unitToMm).toFixed(4));
  const width = Number((side.width * unitToMm).toFixed(4));
  const height = Number((side.height * unitToMm).toFixed(4));

  return {
    topSvg: stackup.top.svg,
    bottomSvg: stackup.bottom.svg,
    minX,
    minY,
    width,
    height,
    layerCount: layers.length,
  };
}

export interface Extracted3dModel {
  format: 'obj' | 'glb';
  modelRelPath: string;
  mtlRelPath: string;
}

export async function extract3dModelUpload(
  filename: string,
  buffer: Buffer,
  destDir: string,
  relPrefix: string
): Promise<Extracted3dModel> {
  // Clean previous model files in destDir
  if (fs.existsSync(destDir)) {
    fs.rmSync(destDir, { recursive: true, force: true });
  }
  fs.mkdirSync(destDir, { recursive: true });

  const lower = filename.toLowerCase();

  if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
    const outName = lower.endsWith('.glb') ? 'board.glb' : 'board.gltf';
    fs.writeFileSync(path.join(destDir, outName), buffer);
    return {
      format: 'glb',
      modelRelPath: `${relPrefix}/${outName}`,
      mtlRelPath: '',
    };
  }

  if (lower.endsWith('.obj')) {
    fs.writeFileSync(path.join(destDir, 'board.obj'), buffer);
    return {
      format: 'obj',
      modelRelPath: `${relPrefix}/board.obj`,
      mtlRelPath: '',
    };
  }

  if (lower.endsWith('.zip')) {
    const zip = await JSZip.loadAsync(buffer);
    let objFile = '';
    let mtlFile = '';
    let glbFile = '';

    for (const [entryPath, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const base = path.basename(entryPath);
      if (!base || base.startsWith('.') || entryPath.includes('__MACOSX')) continue;
      const ext = path.extname(base).toLowerCase();
      if (!['.obj', '.mtl', '.glb', '.gltf', '.png', '.jpg', '.jpeg'].includes(ext)) continue;

      const safeBase = base.replace(/[^\w.\-()\u4e00-\u9fa5]/g, '_');
      const data = await entry.async('nodebuffer');
      fs.writeFileSync(path.join(destDir, safeBase), data);

      if (ext === '.glb' || ext === '.gltf') glbFile = safeBase;
      else if (ext === '.obj' && !objFile) objFile = safeBase;
      else if (ext === '.mtl' && !mtlFile) mtlFile = safeBase;
    }

    if (glbFile) {
      return {
        format: 'glb',
        modelRelPath: `${relPrefix}/${glbFile}`,
        mtlRelPath: '',
      };
    }

    if (!objFile) {
      throw new Error('压缩包中未找到 .obj 或 .glb 3D 模型文件');
    }

    return {
      format: 'obj',
      modelRelPath: `${relPrefix}/${objFile}`,
      mtlRelPath: mtlFile ? `${relPrefix}/${mtlFile}` : '',
    };
  }

  throw new Error('仅支持上传 .zip（嘉立创 3D OBJ 包）、.obj 或 .glb 文件');
}

export async function classifyPcbFile(
  filename: string,
  buffer: Buffer
): Promise<'cpl' | 'gerber' | 'model3d' | 'unknown'> {
  const lower = filename.toLowerCase();
  if (/\.(csv|xlsx|xls|tsv)$/i.test(lower)) return 'cpl';
  if (/\.(obj|glb|gltf)$/i.test(lower)) return 'model3d';
  if (lower.endsWith('.zip')) {
    try {
      const zip = await JSZip.loadAsync(buffer);
      const names = Object.entries(zip.files)
        .filter(([p, e]) => !e.dir && !p.includes('__MACOSX'))
        .map(([p]) => path.basename(p).toLowerCase());
      if (names.some((n) => /\.(obj|glb|gltf)$/i.test(n))) return 'model3d';
      if (names.some((n) => GERBER_EXT_RE.test(n))) return 'gerber';
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
}
