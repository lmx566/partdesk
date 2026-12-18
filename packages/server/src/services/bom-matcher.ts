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

/** Extract pin-count markers like 2P / 4P / 6P / 12P / 16PIN to prevent connector pin mismatches. */
function extractPinCount(text: string): number | null {
  const m = (text || '').toUpperCase().match(/(?:^|[^A-Z0-9])(\d{1,2})\s*(?:P|PIN)(?:$|[^A-Z0-9])/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n >= 1 && n <= 80 ? n : null;
}

function inferBomCategoryHint(row: ParsedBomRow): string | undefined {
  const des = row.designators.toUpperCase();
  const text = `${row.bomName} ${row.bomValue} ${row.bomPkg}`.toUpperCase();
  if (/^C\d|CAP|UF|NF|PF/.test(des) || /\bCAP\b|UF|NF|PF/.test(text)) return '电容';
  if (/^R\d|RES|OHM/.test(des) || /\bRES\b|OHM/.test(text)) return '电阻';
  if (/^L\d|IND|UH|NH/.test(des)) return '电感';
  if (/^LED\d|^D\d|LED/.test(des) || /LED/.test(text)) return '二极管/LED';
  return undefined;
}

function isCategoryCompatibleWithUnit(category: string, unit: ValueUnit): boolean {
  if (unit === 'OHM') return category === '电阻' || category === '其他';
  if (unit === 'PF') return category === '电容' || category === '其他';
  if (unit === 'NH') return category === '电感' || category === '其他';
  return true;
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

  const catHint = inferBomCategoryHint(row);
  const bomValNorm = normalizeEngineeringValue(`${row.bomValue} ${row.bomName}`, catHint);
  const isKnownPassive =
    bomValNorm.valueNorm !== null &&
    (bomValNorm.valueUnit === 'OHM' ||
      bomValNorm.valueUnit === 'PF' ||
      bomValNorm.valueUnit === 'NH');
  const bomPinCount = extractPinCount(`${row.bomName} ${row.bomPkg}`);

  // L2b: Exact model / MPN match (ONLY for non-passives — never match pure-Chinese empty pClean!)
  if (!isKnownPassive) {
    const targets = [row.mfgPart, row.bomName]
      .filter(Boolean)
      .map(cleanModelName)
      .filter((t) => t.length >= 4 && /[A-Z]/.test(t));

    for (const target of targets) {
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
          const aPkg = pkgNorm && a.pkgNorm === pkgNorm ? 1 : 0;
          const bPkg = pkgNorm && b.pkgNorm === pkgNorm ? 1 : 0;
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
    const valPkgMatches = allParts.filter(
      (p) =>
        isCategoryCompatibleWithUnit(p.category, bomValNorm.valueUnit) &&
        valuesEqual(p.valueNorm, p.valueUnit, bomValNorm.valueNorm, bomValNorm.valueUnit) &&
        (!pkgNorm || !p.pkgNorm || p.pkgNorm === pkgNorm)
    );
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
    const diffPkg = allParts.filter(
      (p) =>
        isCategoryCompatibleWithUnit(p.category, bomValNorm.valueUnit) &&
        valuesEqual(p.valueNorm, p.valueUnit, bomValNorm.valueNorm, bomValNorm.valueUnit) &&
        pkgNorm &&
        p.pkgNorm &&
        p.pkgNorm !== pkgNorm
    );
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
  const bomTokens = isKnownPassive
    ? []
    : `${row.bomName} ${row.bomValue}`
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
    pkgNorm === 'HDR-2.54';

  if (!isKnownPassive && (bomTokens.length > 0 || isDistinctiveConnectorPkg)) {
    for (const p of allParts) {
      if (candidates.some((c) => c.partId === p.id)) continue;
      if (p.category === '电阻' || p.category === '电容' || p.category === '电感') continue;

      const partPinCount = extractPinCount(`${p.name} ${p.pkgRaw} ${p.valueRaw}`);
      if (bomPinCount !== null && partPinCount !== null && bomPinCount !== partPinCount) {
        continue;
      }

      const hay = `${p.name} ${p.category} ${p.valueRaw} ${p.pkgRaw} ${p.aliases.join(' ')}`.toLowerCase();
      let hits = 0;
      for (const tok of bomTokens) {
        if (tokenMatchesText(tok, hay)) hits++;
      }

      const exactConnectorPkg = isDistinctiveConnectorPkg && p.pkgNorm === pkgNorm;
      if (exactConnectorPkg || hits >= 2 || (hits >= 1 && catHint && p.category === catHint)) {
        const pkgDiff = pkgNorm && p.pkgNorm && p.pkgNorm !== pkgNorm;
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
