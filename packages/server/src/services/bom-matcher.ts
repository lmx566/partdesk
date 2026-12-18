import {
  normalizeEngineeringValue,
  normalizePackage,
  valuesEqual,
  type BomMatchType,
  type ValueUnit,
} from '@partdesk/shared';
import type { ParsedBomRow } from './bom-parser.js';

export interface MatchablePart {
  id: string;
  name: string;
  category: string;
  valueRaw: string;
  valueNorm: number | null;
  valueUnit: ValueUnit;
  pkgRaw: string;
  pkgNorm: string;
  qty: number;
  lcscCode: string;
  aliases: string[];
}

export interface MatchCandidate {
  partId: string;
  reason: string;
  score: number;
}

export interface BomMatchResult {
  matchedPartId: string | null;
  matchType: BomMatchType;
  matchNote: string;
  candidates: MatchCandidate[];
}

export function buildBomFingerprint(bomName: string, bomPkg: string, bomLcsc: string): string {
  const lcsc = (bomLcsc || '').trim().toUpperCase();
  if (lcsc) return `lcsc:${lcsc}`;
  const pkgNorm = normalizePackage(bomPkg);
  return `nvp:${bomName.trim().toLowerCase()}::${pkgNorm}`;
}

function cleanModelName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[-_\s](TR|T\/R|REEL|TAPE|N4|R2|CT|ND|LF|G4)$/g, '')
    .replace(/[^A-Z0-9.+-]/g, '');
}

const SPEC_OR_NOISE_MPN =
  /^(?:\d+(?:\.\d+)?(?:V|MV|A|MA|UA|W|MW|KW|HZ|KHZ|MHZ|GHZ|OHM|R|K|M|PF|NF|UF|NH|UH|MH|MM|CM|P|PIN|DBI|%|BIT|KBIT|MB|KB|GB)|0201|0402|0603|0805|1206|1210|1812|2010|2512|3225|5050|SOT-?23(?:-\d)?|SOT-?89|SOT-?223|SOD-?\d+[A-Z]*|SOP-?\d+|TSSOP-?\d+|MSOP-?\d+|QFN-?\d+|LQFP-?\d+|TO-?\d+|SMA|SMB|SMC|SMD|SMT|DIP|NPN|PNP|TVS|ESD|LED|RGB|USB|POE|WIFI|UART|SPI|I2C|DC-DC|LDO|TYPE-?C|2\.4G|5G|3\.3V|5V|12V|24V)$/i;

/**
 * Extract individual semiconductor / IC / module MPN tokens from mixed brand + Chinese + spec titles.
 * Examples:
 * - "JSCO 1N4148W 贴片开关二极管" -> ["1N4148W"]
 * - "SS8050LT1 双S大电流三极管" -> ["SS8050LT1"]
 * - "MDD SS310 肖特基二极管" -> ["SS310"]
 * - "SMAJ58A (58V 400W 单向TVS)" -> ["SMAJ58A"]
 * - "E72-2G4M20S1E (CC2652P)" -> ["E72-2G4M20S1E", "CC2652P"]
 */
function extractMpnTokens(text: string): string[] {
  if (!text) return [];
  const rawTokens = text
    .toUpperCase()
    .split(/[\s,;:()（）\[\]【】\/\\，。、|]+|[\u4e00-\u9fa5]+/)
    .map((t) =>
      t
        .replace(/^[-._+]+|[-._+]+$/g, '')
        .replace(/[-_](TR|REEL|TAPE|LF|G4)$/g, '')
    )
    .filter(Boolean);

  const result: string[] = [];
  for (const tok of rawTokens) {
    if (tok.length < 4) continue;
    if (!/[A-Z]/.test(tok) || !/\d/.test(tok)) continue; // MPNs must contain both letters & digits
    if (SPEC_OR_NOISE_MPN.test(tok)) continue;
    // Also skip pure dimension strings like 5.0-W5.0 or L4.3-W2.6 or 2*4P
    if (/^\d+(?:\.\d+)?[*X×]\d+/.test(tok) || /^L\d/.test(tok)) continue;
    if (!result.includes(tok)) result.push(tok);
  }
  return result;
}

/** Check whether two MPN tokens represent the same component (exact or package-suffix variant). */
function mpnTokensMatch(bomTok: string, partTok: string): boolean {
  if (bomTok === partTok) return true;
  // Allow package/reel/grade suffix variant (e.g. SS8050 <-> SS8050LT1, WS2812B <-> WS2812B-B,
  // 1N4148 <-> 1N4148W, AMS1117-3.3 <-> AMS1117-3.3S, UCC27517 <-> UCC27517DBVR).
  // Require shorter token >= 5 chars AND next char after prefix must NOT be a digit (blocks SS31 vs SS310).
  const [shortTok, longTok] = bomTok.length <= partTok.length ? [bomTok, partTok] : [partTok, bomTok];
  if (shortTok.length >= 5 && longTok.startsWith(shortTok)) {
    const nextChar = longTok[shortTok.length];
    if (nextChar && !/\d/.test(nextChar)) {
      return true;
    }
  }
  return false;
}

/** Extract pin-count markers like 2P / 4P / 12P or dual-row 2x4P / 2*4P (= 8P). */
function extractPinCount(text: string): number | null {
  const upper = (text || '').toUpperCase();
  const matrix = upper.match(/(?:^|[^A-Z0-9])(\d)\s*[X*×]\s*(\d{1,2})\s*(?:P|PIN)(?:$|[^A-Z0-9])/);
  if (matrix) {
    const n = parseInt(matrix[1], 10) * parseInt(matrix[2], 10);
    return n >= 1 && n <= 80 ? n : null;
  }
  const m = upper.match(/(?:^|[^A-Z0-9])(\d{1,2})\s*(?:P|PIN)(?:$|[^A-Z0-9])/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n >= 1 && n <= 80 ? n : null;
}

function isFerriteBeadText(text: string, designators = ''): boolean {
  return /磁珠|BEAD|@100MHZ/i.test(text) || /^FB\d/i.test(designators.trim());
}

function inferBomCategoryHint(row: ParsedBomRow): string | undefined {
  const des = row.designators.toUpperCase();
  const text = `${row.bomName} ${row.bomValue} ${row.bomPkg}`.toUpperCase();
  if (isFerriteBeadText(text, des)) return '电感';
  if (/^LED\d|^D\d|LED/.test(des) || /二极管|TVS|肖特基|齐纳|LED/.test(text)) return '二极管/LED';
  if (/^Q\d/.test(des) || /三极管|MOS|NPN|PNP/.test(text)) return 'MOS/三极管';
  if (/^C\d|CAP|UF|NF|PF/.test(des) || /\bCAP\b|UF|NF|PF/.test(text)) return '电容';
  if (/^R\d|RES|OHM/.test(des) || /\bRES\b|OHM/.test(text)) return '电阻';
  if (/^L\d|IND|UH|NH/.test(des)) return '电感';
  return undefined;
}

function isCategoryCompatibleWithUnit(
  part: MatchablePart,
  unit: ValueUnit,
  isBomBead: boolean
): boolean {
  const partIsBead = isFerriteBeadText(`${part.name} ${part.valueRaw}`);
  if (isBomBead) {
    // Ferrite beads (600R@100MHz) use OHM impedance but belong in 电感/其他 — never match ordinary resistors!
    return partIsBead || part.category === '电感';
  }
  if (partIsBead && unit === 'OHM') {
    // Ordinary resistors must NEVER match ferrite beads!
    return false;
  }
  if (unit === 'OHM') return part.category === '电阻' || part.category === '其他';
  if (unit === 'PF') return part.category === '电容' || part.category === '其他';
  if (unit === 'NH') return part.category === '电感' || part.category === '其他';
  return true;
}

function packagesCompatible(bomPkgNorm: string, partPkgNorm: string): boolean {
  if (!bomPkgNorm || !partPkgNorm) return true;
  if (bomPkgNorm === partPkgNorm) return true;
  // SOD-123 and SOD-123FL/F are physically drop-in compatible for diodes like 1N4148W
  if (
    (bomPkgNorm === 'SOD-123' && partPkgNorm === 'SOD-123FL') ||
    (bomPkgNorm === 'SOD-123FL' && partPkgNorm === 'SOD-123')
  ) {
    return true;
  }
  return false;
}

function tokenMatchesText(tok: string, hay: string): boolean {
  // CJK tokens can match directly by substring
  if (/[\u4e00-\u9fa5]/.test(tok)) {
    return hay.includes(tok);
  }
  // ASCII tokens must match on non-alphanumeric boundaries to avoid "25" matching "RLP25FEER050"
  const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(hay);
}

const NOISE_TOKENS = new Set([
  'smd',
  'smt',
  'res',
  'cap',
  'ind',
  'pin',
  'mm',
  'th',
  'dip',
  '1%',
  '5%',
  '10%',
  '20%',
  '1a',
  '2a',
  '3a',
  '5a',
  '3v',
  '5v',
  '12v',
  '24v',
  '50v',
  '100mhz',
]);

export function matchBomRow(
  row: ParsedBomRow,
  allParts: MatchablePart[],
  mappings: Map<string, string>
): BomMatchResult {
  const pkgNorm = normalizePackage(row.bomPkg);
  const fp = buildBomFingerprint(row.bomName, row.bomPkg, row.bomLcsc);

  // L1: Historical mapping memory
  const mappedPartId = mappings.get(fp);
  if (mappedPartId) {
    const found = allParts.find((p) => p.id === mappedPartId);
    if (found) {
      return {
        matchedPartId: found.id,
        matchType: 'memory',
        matchNote: '已记忆',
        candidates: [],
      };
    }
  }

  // Also check name+pkg fallback fingerprint if LCSC fingerprint missed
  if (row.bomLcsc) {
    const altFp = `nvp:${row.bomName.trim().toLowerCase()}::${pkgNorm}`;
    const altMappedId = mappings.get(altFp);
    if (altMappedId) {
      const found = allParts.find((p) => p.id === altMappedId);
      if (found) {
        return {
          matchedPartId: found.id,
          matchType: 'memory',
          matchNote: '已记忆',
          candidates: [],
        };
      }
    }
  }

  // L2a: Exact LCSC code match
  if (row.bomLcsc) {
    const byLcsc = allParts.find(
      (p) => p.lcscCode && p.lcscCode.toUpperCase() === row.bomLcsc.toUpperCase()
    );
    if (byLcsc) {
      return {
        matchedPartId: byLcsc.id,
        matchType: 'exact',
        matchNote: row.bomLcsc,
        candidates: [],
      };
    }
  }

  const isBomBead = isFerriteBeadText(`${row.bomName} ${row.bomValue}`, row.designators);
  const catHint = inferBomCategoryHint(row);
  const bomValNorm = normalizeEngineeringValue(`${row.bomValue} ${row.bomName}`, catHint);
  const isKnownPassive =
    bomValNorm.valueNorm !== null &&
    (bomValNorm.valueUnit === 'OHM' ||
      bomValNorm.valueUnit === 'PF' ||
      bomValNorm.valueUnit === 'NH');
  const bomPinCount = extractPinCount(`${row.bomName} ${row.bomPkg}`);

  const getPartPkgNorm = (p: MatchablePart): string => {
    const base = normalizePackage(p.pkgRaw || p.pkgNorm);
    if (base === '2.54MM' && /(排针|排母|HDR|HEADER)/i.test(p.name)) {
      return 'HDR-2.54';
    }
    return base;
  };

  // L2b: Exact model / MPN match (ONLY for non-passives — never match pure-Chinese empty pClean!)
  if (!isKnownPassive) {
    const bomMpnTokens = extractMpnTokens(`${row.mfgPart} ${row.bomName}`);
    const fallbackTargets = [row.mfgPart, row.bomName]
      .filter(Boolean)
      .map(cleanModelName)
      .filter((t) => t.length >= 4 && /[A-Z]/.test(t));

    // Pass 1: Tokenized MPN matching (handles "JSCO 1N4148W ...", "MDD SS310 ...", "SS8050LT1 双S...",
    // "SS34 (USB防倒灌)", "SMAJ58A (58V 400W 单向TVS)", "WS2812B-B/W ..." accurately)
    if (bomMpnTokens.length > 0) {
      const mpnMatches = allParts.filter((p) => {
        if (p.category === '电阻' || p.category === '电容' || p.category === '电感') return false;
        const partPinCount = extractPinCount(`${p.name} ${p.pkgRaw} ${p.valueRaw}`);
        if (bomPinCount !== null && partPinCount !== null && bomPinCount !== partPinCount) {
          return false;
        }
        const partMpns = extractMpnTokens(`${p.name} ${p.valueRaw}`);
        if (partMpns.length === 0) return false;
        return bomMpnTokens.some((bt) => partMpns.some((pt) => mpnTokensMatch(bt, pt)));
      });

      if (mpnMatches.length > 0) {
        mpnMatches.sort((a, b) => {
          const aPkgNorm = getPartPkgNorm(a);
          const bPkgNorm = getPartPkgNorm(b);
          const aExactPkg = pkgNorm && aPkgNorm === pkgNorm ? 2 : packagesCompatible(pkgNorm, aPkgNorm) ? 1 : 0;
          const bExactPkg = pkgNorm && bPkgNorm === pkgNorm ? 2 : packagesCompatible(pkgNorm, bPkgNorm) ? 1 : 0;
          if (aExactPkg !== bExactPkg) return bExactPkg - aExactPkg;
          return b.qty - a.qty;
        });
        return {
          matchedPartId: mpnMatches[0].id,
          matchType: 'exact',
          matchNote: '型号',
          candidates: mpnMatches.slice(1, 4).map((p) => ({
            partId: p.id,
            reason: '同型号备选',
            score: 85,
          })),
        };
      }
    }

    // Pass 2: Fallback normalized full-model match for legacy/custom model names
    for (const target of fallbackTargets) {
      const exactModelMatches = allParts.filter((p) => {
        // Never allow passive parts to hijack IC/connector model matching
        if (p.category === '电阻' || p.category === '电容' || p.category === '电感') return false;

        // Guard against connector pin-count mismatch (e.g. XH2.54-12P must not match XH2.54-2P)
        const partPinCount = extractPinCount(`${p.name} ${p.pkgRaw} ${p.valueRaw}`);
        if (bomPinCount !== null && partPinCount !== null && bomPinCount !== partPinCount) {
          return false;
        }

        const pClean = cleanModelName(p.name);
        // Critical: pure-Chinese names yield pClean === "" and must NEVER match!
        if (pClean.length < 4 || !/[A-Z]/.test(pClean)) return false;

        if (pClean === target) return true;

        // Allow suffix/prefix variant matching (e.g. AMS1117-3.3S vs AMS1117-3.3,
        // UCC27517DBVR(UMW) vs UCC27517DBVR, ESP32-S3-WROOM-1U-N16R8 vs full LCSC title)
        const minLen = Math.min(pClean.length, target.length);
        const maxLen = Math.max(pClean.length, target.length);
        if (minLen < 5) return false;

        const startsMatch = pClean.startsWith(target) || target.startsWith(pClean);
        if (startsMatch && minLen >= 6) return true;

        if (minLen / maxLen >= 0.55 && (pClean.includes(target) || target.includes(pClean))) {
          return true;
        }

        return false;
      });

      if (exactModelMatches.length > 0) {
        exactModelMatches.sort((a, b) => {
          const aPkg = pkgNorm && packagesCompatible(pkgNorm, getPartPkgNorm(a)) ? 1 : 0;
          const bPkg = pkgNorm && packagesCompatible(pkgNorm, getPartPkgNorm(b)) ? 1 : 0;
          if (aPkg !== bPkg) return bPkg - aPkg;
          return b.qty - a.qty;
        });
        return {
          matchedPartId: exactModelMatches[0].id,
          matchType: 'exact',
          matchNote: '型号',
          candidates: exactModelMatches.slice(1, 4).map((p) => ({
            partId: p.id,
            reason: '同型号备选',
            score: 85,
          })),
        };
      }
    }
  }

  // L3: Normalized engineering value + normalized package match
  if (bomValNorm.valueNorm !== null && bomValNorm.valueUnit !== 'NONE') {
    const valPkgMatches = allParts.filter((p) => {
      const partPkgNorm = getPartPkgNorm(p);
      return (
        isCategoryCompatibleWithUnit(p, bomValNorm.valueUnit, isBomBead) &&
        valuesEqual(p.valueNorm, p.valueUnit, bomValNorm.valueNorm, bomValNorm.valueUnit) &&
        packagesCompatible(pkgNorm, partPkgNorm)
      );
    });
    if (valPkgMatches.length > 0) {
      valPkgMatches.sort((a, b) => b.qty - a.qty);
      const best = valPkgMatches[0];
      const dispFrom = row.bomValue || row.bomName;
      const note =
        best.valueRaw && dispFrom.toLowerCase() !== best.valueRaw.toLowerCase()
          ? `${dispFrom} → ${best.valueRaw}`
          : '值+封装';
      return {
        matchedPartId: best.id,
        matchType: 'smart',
        matchNote: note,
        candidates: valPkgMatches.slice(1, 4).map((p) => ({
          partId: p.id,
          reason: '同值备选',
          score: 80,
        })),
      };
    }
  }

  // L4: Fuzzy candidate recommendations
  const candidates: MatchCandidate[] = [];

  // L4a: Same engineering value, different package
  if (bomValNorm.valueNorm !== null && bomValNorm.valueUnit !== 'NONE') {
    const diffPkg = allParts.filter((p) => {
      const partPkgNorm = getPartPkgNorm(p);
      return (
        isCategoryCompatibleWithUnit(p, bomValNorm.valueUnit, isBomBead) &&
        valuesEqual(p.valueNorm, p.valueUnit, bomValNorm.valueNorm, bomValNorm.valueUnit) &&
        pkgNorm &&
        partPkgNorm &&
        !packagesCompatible(pkgNorm, partPkgNorm)
      );
    });
    for (const p of diffPkg) {
      candidates.push({
        partId: p.id,
        reason: `封装不同 (${p.pkgRaw || p.pkgNorm})`,
        score: 70,
      });
    }
  }

  // L4b: Token / keyword overlap ONLY for non-passive components.
  // Never feed raw mechanical footprint strings (L4.8-W3.9-P2.50) into tokens,
  // never match pure numbers, and never recommend passives for non-passive BOM items.
  const normalizeFreqStr = (s: string) =>
    s.replace(/(\d+)\.0+(?=\s*(?:mhz|khz|ghz|hz)\b)/gi, '$1');

  const bomTokens = isKnownPassive
    ? []
    : normalizeFreqStr(`${row.bomName} ${row.bomValue}`)
        .toLowerCase()
        .replace(/warm\s*white/g, '暖白')
        .replace(/white/g, '白')
        .replace(/red/g, '红')
        .replace(/green/g, '绿')
        .replace(/blue/g, '蓝')
        .split(/[^a-z0-9\u4e00-\u9fa5.]+/)
        .filter((t) => {
          if (!t || NOISE_TOKENS.has(t)) return false;
          if (/^\d+(?:\.\d+)?$/.test(t)) return false; // drop bare numbers like 25 / 50 / 2.54
          if (/[\u4e00-\u9fa5]/.test(t)) return t.length >= 2;
          return t.length >= 3;
        });

  const isDistinctiveConnectorPkg =
    pkgNorm === 'TYPE-C-16P' ||
    pkgNorm === 'TYPE-C-6P' ||
    pkgNorm === 'TYPE-C-24P' ||
    pkgNorm === 'HDR-2.54' ||
    pkgNorm === 'XTAL-3225' ||
    pkgNorm === 'XTAL-5032';

  if (!isKnownPassive && (bomTokens.length > 0 || isDistinctiveConnectorPkg)) {
    for (const p of allParts) {
      if (candidates.some((c) => c.partId === p.id)) continue;
      if (p.category === '电阻' || p.category === '电容' || p.category === '电感') continue;

      const partPinCount = extractPinCount(`${p.name} ${p.pkgRaw} ${p.valueRaw}`);
      if (bomPinCount !== null && partPinCount !== null && bomPinCount !== partPinCount) {
        continue;
      }

      const partPkgNorm = getPartPkgNorm(p);
      const hay = normalizeFreqStr(
        `${p.name} ${p.category} ${p.valueRaw} ${p.pkgRaw} ${p.aliases.join(' ')}`
      ).toLowerCase();
      let hits = 0;
      for (const tok of bomTokens) {
        if (tokenMatchesText(tok, hay)) hits++;
      }

      const exactConnectorPkg = isDistinctiveConnectorPkg && partPkgNorm === pkgNorm;
      if (exactConnectorPkg || hits >= 2 || (hits >= 1 && catHint && p.category === catHint)) {
        const pkgDiff = pkgNorm && partPkgNorm && !packagesCompatible(pkgNorm, partPkgNorm);
        candidates.push({
          partId: p.id,
          reason: pkgDiff ? `封装不同 (${p.pkgRaw || p.pkgNorm})` : '相似器件',
          score: (exactConnectorPkg ? 50 : 0) + hits * 20 + (pkgDiff ? 0 : 15),
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const topCandidates = candidates.slice(0, 3);

  if (topCandidates.length > 0) {
    return {
      matchedPartId: null,
      matchType: 'candidate',
      matchNote: topCandidates[0].reason,
      candidates: topCandidates,
    };
  }

  return {
    matchedPartId: null,
    matchType: 'missing',
    matchNote: '',
    candidates: [],
  };
}
