import type { ValueUnit } from '../types/index.js';

export interface NormalizedValue {
  valueNorm: number | null;
  valueUnit: ValueUnit;
  aliases: string[];
  display: string;
}

const COMMON_CAP_3DIGIT = new Set([
  '100', '150', '180', '200', '220', '270', '330', '470', '680',
  '101', '151', '221', '331', '471', '681',
  '102', '222', '332', '472', '682',
  '103', '223', '333', '473', '683',
  '104', '224', '334', '474', '684',
  '105', '225', '475',
  '106', '226', '476',
  '107',
]);

function formatTrimmed(num: number): string {
  const fixed = Number(num.toPrecision(4));
  return String(fixed);
}

/** Generate standard 3-digit EIA code if representable cleanly */
function toThreeDigitCode(val: number): string | null {
  if (!Number.isFinite(val) || val < 10) return null;
  const exp = Math.floor(Math.log10(val)) - 1;
  if (exp < 0 || exp > 7) return null;
  const sig = Math.round(val / Math.pow(10, exp));
  if (sig < 10 || sig > 99) return null;
  if (Math.abs(sig * Math.pow(10, exp) - val) / val > 1e-4) return null;
  return `${sig}${exp}`;
}

export function buildValueAliases(valueNorm: number, valueUnit: ValueUnit): string[] {
  const set = new Set<string>();

  if (valueUnit === 'OHM') {
    if (valueNorm === 0) {
      set.add('0r');
      set.add('0ω');
      set.add('0ohm');
      return Array.from(set);
    }
    const code3 = toThreeDigitCode(valueNorm);
    if (code3) set.add(code3);

    if (valueNorm >= 1_000_000) {
      const m = formatTrimmed(valueNorm / 1_000_000);
      set.add(`${m}m`);
      set.add(`${m}mω`);
      if (m.includes('.')) set.add(m.replace('.', 'm'));
    } else if (valueNorm >= 1_000) {
      const k = formatTrimmed(valueNorm / 1_000);
      set.add(`${k}k`);
      set.add(`${k}kω`);
      set.add(`${k}kohm`);
      if (k.includes('.')) set.add(k.replace('.', 'k'));
      set.add(`${formatTrimmed(valueNorm)}r`);
    } else if (valueNorm < 1 && valueNorm > 0) {
      const r = formatTrimmed(valueNorm);
      const mohm = formatTrimmed(valueNorm * 1000);
      set.add(`${r}r`);
      set.add(`${r}ω`);
      set.add(`${r}ohm`);
      set.add(`${mohm}mω`);
      set.add(`${mohm}mohm`);
      if (r.includes('.')) set.add(r.replace('.', 'r'));
    } else {
      const r = formatTrimmed(valueNorm);
      set.add(`${r}r`);
      set.add(`${r}ω`);
      set.add(`${r}ohm`);
      if (r.includes('.')) set.add(r.replace('.', 'r'));
    }
  } else if (valueUnit === 'PF') {
    const code3 = toThreeDigitCode(valueNorm);
    if (code3) set.add(code3);

    if (valueNorm >= 1_000_000) {
      const uf = formatTrimmed(valueNorm / 1_000_000);
      set.add(`${uf}uf`);
      set.add(`${uf}μf`);
      if (valueNorm < 10_000_000) {
        set.add(`${formatTrimmed(valueNorm / 1_000)}nf`);
      }
    } else if (valueNorm >= 1_000) {
      const nf = formatTrimmed(valueNorm / 1_000);
      set.add(`${nf}nf`);
      set.add(`${nf}n`);
      const uf = formatTrimmed(valueNorm / 1_000_000);
      set.add(`${uf}uf`);
      set.add(`${uf}μf`);
    } else {
      const pf = formatTrimmed(valueNorm);
      set.add(`${pf}pf`);
      set.add(`${pf}p`);
    }
  } else if (valueUnit === 'NH') {
    if (valueNorm >= 1_000_000) {
      const mh = formatTrimmed(valueNorm / 1_000_000);
      set.add(`${mh}mh`);
    } else if (valueNorm >= 1_000) {
      const uh = formatTrimmed(valueNorm / 1_000);
      set.add(`${uh}uh`);
      set.add(`${uh}μh`);
      if (uh.includes('.')) set.add(uh.replace('.', 'r'));
    } else {
      set.add(`${formatTrimmed(valueNorm)}nh`);
    }
  }

  return Array.from(set);
}

/**
 * Parse engineering value strings into canonical (valueNorm, valueUnit).
 * Context hint (e.g. category '电阻' | '电容' | '电感') disambiguates bare 3-digit codes like 103 / 104 / 4R7.
 */
export function normalizeEngineeringValue(
  raw: string,
  categoryHint?: string
): NormalizedValue {
  const input = (raw || '').trim();
  if (!input) {
    return { valueNorm: null, valueUnit: 'NONE', aliases: [], display: '' };
  }

  const normalizedText = input.replace(/Ω|欧姆|欧/g, 'ohm').replace(/μ|µ/g, 'u');

  const isCapHint = categoryHint === '电容';
  const isResHint = categoryHint === '电阻';
  const isIndHint = categoryHint === '电感';
  const isNonPassiveHint =
    categoryHint === '二极管/LED' ||
    categoryHint === 'MOS/三极管' ||
    categoryHint === '芯片 IC' ||
    categoryHint === '接插件' ||
    categoryHint === '模块';

  if (isNonPassiveHint) {
    return { valueNorm: null, valueUnit: 'NONE', aliases: [], display: input };
  }

  // 1. Capacitance explicit units (pF / nF / uF)
  const capMatch = normalizedText.match(/(?:^|[^\da-z])(\d+(?:\.\d+)?)\s*(pf|nf|uf)(?:$|[^a-z0-9])/i);
  if (capMatch) {
    const num = parseFloat(capMatch[1]);
    const unit = capMatch[2].toLowerCase();
    const mult = unit === 'pf' ? 1 : unit === 'nf' ? 1_000 : 1_000_000;
    const pf = num * mult;
    return {
      valueNorm: pf,
      valueUnit: 'PF',
      aliases: buildValueAliases(pf, 'PF'),
      display: `${capMatch[1]}${unit === 'pf' ? 'pF' : unit === 'nf' ? 'nF' : 'uF'}`,
    };
  }

  // 2. Inductance explicit units (nH / uH / mH)
  const indMatch = normalizedText.match(/(?:^|[^\da-z])(\d+(?:\.\d+)?)\s*(nh|uh|mh)(?:$|[^a-z0-9])/i);
  if (indMatch) {
    const num = parseFloat(indMatch[1]);
    const unit = indMatch[2].toLowerCase();
    const mult = unit === 'nh' ? 1 : unit === 'uh' ? 1_000 : 1_000_000;
    const nh = num * mult;
    return {
      valueNorm: nh,
      valueUnit: 'NH',
      aliases: buildValueAliases(nh, 'NH'),
      display: `${indMatch[1]}${unit === 'nh' ? 'nH' : unit === 'uh' ? 'uH' : 'mH'}`,
    };
  }

  // 3. European / RKM notation: 4k7, 2R2, 0R1, 1M5, 4n7
  // Strictly limit fractional digits to 1..2 and require non-alphanumeric boundary so JEDEC MPNs
  // like 1N4148W / 1N5822 / 2N7002 are NEVER mis-parsed as nanofarad capacitors!
  const rkmCap = normalizedText.match(/(?:^|[^\da-z])(\d{1,3})n(\d{1,2})(?:$|[^a-z0-9])/i);
  if (rkmCap) {
    const nf = parseFloat(`${rkmCap[1]}.${rkmCap[2]}`);
    const pf = nf * 1_000;
    return {
      valueNorm: pf,
      valueUnit: 'PF',
      aliases: buildValueAliases(pf, 'PF'),
      display: `${nf}nF`,
    };
  }

  const rkmRes = normalizedText.match(/(?:^|[^\da-z])(\d{1,3})([rkm])(\d{1,2})(?:$|[^a-z0-9])/i);
  if (rkmRes) {
    const letter = rkmRes[2].toLowerCase();
    const num = parseFloat(`${rkmRes[1]}.${rkmRes[3]}`);
    if (isIndHint && letter === 'r') {
      const nh = num * 1_000;
      return {
        valueNorm: nh,
        valueUnit: 'NH',
        aliases: buildValueAliases(nh, 'NH'),
        display: `${num}uH`,
      };
    }
    const mult = letter === 'r' ? 1 : letter === 'k' ? 1_000 : 1_000_000;
    const ohm = num * mult;
    return {
      valueNorm: ohm,
      valueUnit: 'OHM',
      aliases: buildValueAliases(ohm, 'OHM'),
      display: letter === 'r' ? `${num}Ω` : letter === 'k' ? `${num}kΩ` : `${num}MΩ`,
    };
  }

  // 4. Resistance explicit units: 10k, 4.7kohm, 100R, 0R, 1Mohm, 50mohm (milliohm!), 220ohm, 600R@100MHz
  // Note: strictly distinguish lowercase "mΩ / mohm" (milliohm = 0.001Ω) vs uppercase "MΩ / Mohm / M" (megaohm = 1,000,000Ω)
  const resMatch = normalizedText.match(
    /(?:^|[^\da-z])(\d+(?:\.\d+)?)\s*(kohm|mohm|ohm|k|m|r)(?:$|[^a-z0-9])/i
  );
  if (resMatch) {
    const num = parseFloat(resMatch[1]);
    const rawUnit = resMatch[2];
    const unit = rawUnit.toLowerCase();
    // Guard against "4M" inside "4MB" or "3000K" color temp for LEDs
    const isColorTemp = unit === 'k' && num >= 1800 && num <= 12000 && categoryHint === '二极管/LED';
    // Guard against bare lowercase "m" (like "2m" meter length or "1.5m") unless explicit "mohm"
    const isMilliohm = rawUnit.startsWith('m') && unit === 'mohm';
    const isBareLowerM = rawUnit === 'm';
    if (!isColorTemp && !isBareLowerM) {
      const mult =
        unit === 'k' || unit === 'kohm'
          ? 1_000
          : isMilliohm
            ? 0.001
            : unit === 'm' || unit === 'mohm'
              ? 1_000_000
              : 1;
      const ohm = Number((num * mult).toPrecision(6));
      const suffix =
        mult === 1_000 ? 'kΩ' : mult === 1_000_000 ? 'MΩ' : mult === 0.001 ? 'mΩ' : 'Ω';
      return {
        valueNorm: ohm,
        valueUnit: 'OHM',
        aliases: buildValueAliases(ohm, 'OHM'),
        display: `${resMatch[1]}${suffix}`,
      };
    }
  }

  // 5. Shorthand "100n" (without F) — require non-alphanumeric trailing boundary so "1N4148W" never matches!
  const shortNf = normalizedText.match(/(?:^|[^\da-z])(\d+(?:\.\d+)?)n(?:$|[^a-z0-9])/i);
  if (shortNf) {
    const pf = parseFloat(shortNf[1]) * 1_000;
    return {
      valueNorm: pf,
      valueUnit: 'PF',
      aliases: buildValueAliases(pf, 'PF'),
      display: `${shortNf[1]}nF`,
    };
  }

  // 6. EIA 3-digit or 4-digit codes (e.g. 104, 105, 472, 1002)
  // Must be bounded by non-alphanumeric chars so digits inside IC names (e.g. INA226AIDGSR) are NEVER parsed as capacitors!
  const code4 = normalizedText.match(/(?:^|[^a-zA-Z0-9])([1-9]\d{2})(\d)(?:$|[^a-zA-Z0-9])/);
  if (isResHint && code4) {
    const ohm = parseInt(code4[1], 10) * Math.pow(10, parseInt(code4[2], 10));
    return {
      valueNorm: ohm,
      valueUnit: 'OHM',
      aliases: buildValueAliases(ohm, 'OHM'),
      display: ohm >= 1000 ? `${formatTrimmed(ohm / 1000)}kΩ` : `${ohm}Ω`,
    };
  }

  const code3 = normalizedText.match(/(?:^|[^a-zA-Z0-9])([1-9]\d)(\d)(?:$|[^a-zA-Z0-9])/);
  if (code3) {
    const rawCode = `${code3[1]}${code3[2]}`;
    const sig = parseInt(code3[1], 10);
    const exp = parseInt(code3[2], 10);
    if (isCapHint || (!isResHint && !isIndHint && COMMON_CAP_3DIGIT.has(rawCode) && exp >= 2 && exp <= 6)) {
      const pf = sig * Math.pow(10, exp);
      const disp = pf >= 1_000_000 ? `${formatTrimmed(pf / 1_000_000)}uF` : pf >= 1_000 ? `${formatTrimmed(pf / 1_000)}nF` : `${pf}pF`;
      return {
        valueNorm: pf,
        valueUnit: 'PF',
        aliases: buildValueAliases(pf, 'PF'),
        display: disp,
      };
    }
    if (isResHint && exp <= 6) {
      const ohm = sig * Math.pow(10, exp);
      const disp = ohm >= 1_000_000 ? `${formatTrimmed(ohm / 1_000_000)}MΩ` : ohm >= 1_000 ? `${formatTrimmed(ohm / 1_000)}kΩ` : `${ohm}Ω`;
      return {
        valueNorm: ohm,
        valueUnit: 'OHM',
        aliases: buildValueAliases(ohm, 'OHM'),
        display: disp,
      };
    }
  }

  return { valueNorm: null, valueUnit: 'NONE', aliases: [], display: input };
}

export function valuesEqual(
  aVal: number | null,
  aUnit: ValueUnit,
  bVal: number | null,
  bUnit: ValueUnit
): boolean {
  if (aVal === null || bVal === null) return false;
  if (aUnit === 'NONE' || bUnit === 'NONE' || aUnit !== bUnit) return false;
  if (aVal === 0 && bVal === 0) return true;
  const denom = Math.max(Math.abs(aVal), Math.abs(bVal));
  return Math.abs(aVal - bVal) / denom < 1e-5;
}

/** Returns a short equivalence hint string for the search bar when a query maps to multiple engineering notations */
export function detectEquivQuery(query: string): {
  norm: NormalizedValue;
  hint: string;
} | null {
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    // Only consider tokens that look like engineering values (avoid matching packages like 0603)
    if (/^(0201|0402|0603|0805|1206|1210|2010|2512)$/.test(token)) continue;
    const norm = normalizeEngineeringValue(token);
    if (norm.valueNorm !== null && norm.valueUnit !== 'NONE' && norm.aliases.length >= 2) {
      const unique = Array.from(new Set(norm.aliases)).slice(0, 3);
      return { norm, hint: unique.join(' = ') };
    }
  }
  return null;
}
