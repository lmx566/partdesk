import type { PartCategory, ParsedTitleResult, PurchaseChannel } from '../types/index.js';
import { normalizeEngineeringValue } from '../normalize/units.js';
import { normalizePackage } from '../normalize/packages.js';

function detectChannelAndLcsc(text: string): { channel: PurchaseChannel; lcscCode: string } {
  const lcscMatch = text.match(/\b(C\d{4,8})\b/i);
  const lcscCode = lcscMatch ? lcscMatch[1].toUpperCase() : '';

  if (/拼多多|PDD/i.test(text)) {
    return { channel: '拼多多', lcscCode };
  }
  if (/淘宝|天猫/i.test(text)) {
    return { channel: '淘宝', lcscCode };
  }
  if (/嘉立创|立创|LCSC/i.test(text) || lcscCode) {
    return { channel: '嘉立创', lcscCode };
  }
  return { channel: '拼多多', lcscCode };
}

function detectCategory(text: string): PartCategory {
  if (/电容|MLCC|X7R|X5R|C0G|NP0|电解|\d+\s*(?:uF|μF|nF|pF)/i.test(text)) return '电容';
  if (/贴片电阻|色环电阻|电阻|欧姆|\d+(?:\.\d+)?\s*(?:kΩ|MΩ|Ω|kohm|ohm)|\d+[kMr]\d/i.test(text)) return '电阻';
  if (/电感|磁珠|\d+(?:\.\d+)?\s*(?:uH|μH|mH|nH)/i.test(text)) return '电感';
  if (/LED|发光二极管|二极管|肖特基|稳压管|TVS|ESD|1N4148|SS34|B5819/i.test(text)) return '二极管/LED';
  if (/MOS|NMOS|PMOS|场效应|三极管|AO3400|AO3401|S8050|S8550|2N7002|MMBT/i.test(text)) return 'MOS/三极管';
  if (/TYPE-?C|USB-?C|母座|公头|接插件|排针|排母|端子|XH2\.54|PH2\.0|轻触开关|拨动开关|按键|DC座/i.test(text)) {
    return '接插件';
  }
  if (/开发板|模块|模组|传感器|ESP32|ESP8266|OLED|SHT\d+|DHT\d+|BME\d+|MPU\d+/i.test(text)) {
    return '模块';
  }
  if (/芯片|LDO|稳压|DCDC|降压|升压|MCU|单片机|运放|驱动|串口|STM32|CH340|AMS1117|LM\d+|NE555|TP4056|XL\d+|ME6211/i.test(text)) {
    return '芯片 IC';
  }
  return '其他';
}

function extractPackageRaw(text: string): string {
  // Check explicit SMD sizes, IC packages, Type-C
  const patterns = [
    /(?:^|[^0-9])(0201|0402|0603|0805|1206|1210|2010|2512)(?:$|[^0-9])/,
    /\b(SOT-?223(?:-?\d+P?)?|SOT-?23(?:-?[356]L?)?|SOT-?89)\b/i,
    /\b(SOIC-?\d+|SOP-?\d+|TSSOP-?\d+|SSOP-?\d+|MSOP-?\d+|QFN-?\d+|LQFP-?\d+|DFN-?\d+|DIP-?\d+)\b/i,
    /\b(TO-?(?:92|220|252|263))\b/i,
    /\b(SOD-?(?:123|323|523)|SMA|SMB|SMC)\b/i,
    /(TYPE-?C\s*16P|TYPE-?C\s*6P|TYPE-?C\s*24P|16P)/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) {
      if (m[1].toUpperCase() === '16P') return 'TYPE-C-16P';
      return m[1].toUpperCase().replace(/\s+/g, '-');
    }
  }
  if (/模块|开发板|模组/.test(text)) return 'Module';
  if (/直插|插件/.test(text)) return '直插';
  return '';
}

function extractDisplayValue(text: string, category: PartCategory): string {
  // Try engineering value first for passives
  const norm = normalizeEngineeringValue(text, category);
  if (norm.valueNorm !== null && norm.valueUnit !== 'NONE') {
    return norm.display;
  }
  // Fallback: voltage / current / pin count / color temp
  const m = text.match(/(\d+(?:\.\d+)?\s*(?:V|mA|A|W|MHz|K|Pin|P))\b/i);
  return m ? m[1].replace(/\s+/g, '') : '';
}

export function parsePartTitle(rawInput: string): ParsedTitleResult {
  const text = (rawInput || '').trim();
  const { channel, lcscCode } = detectChannelAndLcsc(text);
  const category = detectCategory(text);

  // Extract quantity
  const qtyMatch = text.match(/(\d+)\s*(?:个|只|颗|片|套|条|根|pcs)/i);
  const qty = qtyMatch ? Math.max(1, parseInt(qtyMatch[1], 10)) : 10;

  // Extract total price -> estimate unit price
  const priceMatch = text.match(/(?:¥|￥)\s*(\d+(?:\.\d+)?)/);
  const totalPrice = priceMatch ? parseFloat(priceMatch[1]) : 0;
  const unitPrice = totalPrice > 0 ? Number((totalPrice / qty).toFixed(4)) : 0;

  const pkgRaw = extractPackageRaw(text);
  const pkgNorm = normalizePackage(pkgRaw);

  const normVal = normalizeEngineeringValue(text, category);
  const valueRaw = normVal.valueNorm !== null ? normVal.display : extractDisplayValue(text, category);

  // Clean promotional noise from display name
  const cleanedName = text
    .replace(/【[^】]*】/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/(?:包邮|全新原装|原装正品|厂家直销|现货秒发|现货|买\d+送\d+|拼多多|淘宝|天猫|嘉立创|立创商城)/g, ' ')
    .replace(/(?:¥|￥)\s*\d+(?:\.\d+)?/g, ' ')
    .replace(/\d+\s*(?:个|只|颗|片|套|条|根|pcs)(?:\/[包袋盒盘])?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);

  return {
    name: cleanedName || text.slice(0, 40),
    category,
    valueRaw,
    valueNorm: normVal.valueNorm,
    valueUnit: normVal.valueUnit,
    pkgRaw,
    pkgNorm,
    qty,
    unitPrice,
    channel,
    lcscCode,
  };
}

export function parseMultiLineTitles(multiline: string): ParsedTitleResult[] {
  return multiline
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parsePartTitle);
}
