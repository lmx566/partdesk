import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import iconv from 'iconv-lite';

export interface ParsedBomRow {
  designators: string;
  bomName: string;
  bomValue: string;
  bomPkg: string;
  bomLcsc: string;
  mfgPart: string;
  perBoard: number;
}

const HEADER_ALIASES: Record<keyof ParsedBomRow, string[]> = {
  bomName: ['name', '名称', '器件名', '器件名称', 'comment', 'part', 'component', '器件'],
  bomValue: ['value', '值', '参数', '器件值', '规格'],
  designators: ['designator', '位号', 'refdes', 'reference'],
  bomPkg: ['footprint', '封装', 'pcb footprint', 'package', 'device footprint'],
  perBoard: ['quantity', '数量', 'qty', 'count'],
  bomLcsc: ['supplier part', '立创编号', 'lcsc part', 'lcsc', '供应商编号', '商城编号', 'lcsc part #'],
  mfgPart: ['manufacturer part', '制造商编号', '型号', 'mpn', 'manufacturer part number'],
};

const IGNORE_PATTERNS = /fiducial|mounting[_\s-]?hole|test[_\s-]?point|^mh\d|^tp\d|^h\d+$/i;

function decodeTextBuffer(buf: Buffer): string {
  // Check UTF-16LE / UTF-16BE BOM (EasyEDA Standard often exports UTF-16LE TSV/CSV!)
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return iconv.decode(buf, 'utf16-le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return iconv.decode(buf, 'utf16-be');
  }
  // Check UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  const utf8 = buf.toString('utf8');
  // Fallback to GBK if UTF-8 produces replacement characters
  if (utf8.includes('\uFFFD')) {
    return iconv.decode(buf, 'gbk');
  }
  return utf8;
}

function findColumnIndex(headers: string[], field: keyof ParsedBomRow): number {
  const aliases = HEADER_ALIASES[field];
  const lower = headers.map((h) => h.trim().toLowerCase());
  // Exact match first
  for (const alias of aliases) {
    const idx = lower.indexOf(alias);
    if (idx !== -1) return idx;
  }
  // Partial match fallback
  for (const alias of aliases) {
    const idx = lower.findIndex((h) => h.includes(alias));
    if (idx !== -1) return idx;
  }
  return -1;
}

function rowsToBomItems(matrix: string[][]): ParsedBomRow[] {
  if (!matrix.length) return [];

  // Find header row (first row containing at least 2 recognized BOM headers)
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(matrix.length, 10); i++) {
    const row = matrix[i].map((c) => String(c ?? '').trim());
    let hits = 0;
    for (const key of Object.keys(HEADER_ALIASES) as (keyof ParsedBomRow)[]) {
      if (findColumnIndex(row, key) !== -1) hits++;
    }
    if (hits >= 2) {
      headerRowIdx = i;
      break;
    }
  }

  const headers = matrix[headerRowIdx].map((c) => String(c ?? '').trim());
  const idxName = findColumnIndex(headers, 'bomName');
  const idxValue = findColumnIndex(headers, 'bomValue');
  const idxDes = findColumnIndex(headers, 'designators');
  const idxPkg = findColumnIndex(headers, 'bomPkg');
  const idxQty = findColumnIndex(headers, 'perBoard');
  const idxLcsc = findColumnIndex(headers, 'bomLcsc');
  const idxMfg = findColumnIndex(headers, 'mfgPart');

  const results: ParsedBomRow[] = [];

  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const row = matrix[r];
    if (!row || row.every((cell) => !String(cell ?? '').trim())) continue;

    const get = (idx: number) => (idx >= 0 ? String(row[idx] ?? '').trim() : '');

    const designators = get(idxDes);
    const bomValue = get(idxValue);
    const mfgPart = get(idxMfg);
    const rawName = get(idxName);
    const bomPkg = get(idxPkg);
    const rawLcsc = get(idxLcsc);

    const bomName = rawName || mfgPart || bomValue;
    if (!bomName) continue;

    // Skip fiducials, mounting holes, test points
    if (IGNORE_PATTERNS.test(bomPkg) || IGNORE_PATTERNS.test(bomName)) continue;

    // Parse quantity
    let perBoard = parseInt(get(idxQty), 10);
    if (!Number.isFinite(perBoard) || perBoard <= 0) {
      perBoard = designators ? designators.split(/[,，\s]+/).filter(Boolean).length : 1;
    }

    // Extract clean LCSC code (Cxxxx)
    const lcscMatch = rawLcsc.match(/\b(C\d{4,8})\b/i);
    const bomLcsc = lcscMatch ? lcscMatch[1].toUpperCase() : '';

    results.push({
      designators,
      bomName,
      bomValue,
      bomPkg,
      bomLcsc,
      mfgPart,
      perBoard,
    });
  }

  return results;
}

export function parseBomFile(filename: string, buffer: Buffer): ParsedBomRow[] {
  const lowerName = filename.toLowerCase();
  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const sheetName = wb.SheetNames[0];
    if (!sheetName) return [];
    const sheet = wb.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: '' });
    return rowsToBomItems(matrix);
  }

  const text = decodeTextBuffer(buffer);
  const parsed = Papa.parse<string[]>(text, {
    skipEmptyLines: true,
    delimitersToGuess: [',', '\t', ';'],
  });
  return rowsToBomItems(parsed.data || []);
}
