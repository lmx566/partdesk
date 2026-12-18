import { describe, expect, it } from 'vitest';
import {
  normalizeEngineeringValue,
  valuesEqual,
  detectEquivQuery,
  normalizePackage,
  parsePartTitle,
  parseComponentBarcode,
} from '../index.js';

describe('Engineering unit normalization', () => {
  it('normalizes equivalent capacitance notations (100nF = 0.1uF = 104)', () => {
    const a = normalizeEngineeringValue('100nF');
    const b = normalizeEngineeringValue('0.1uF');
    const c = normalizeEngineeringValue('104', '电容');
    const d = normalizeEngineeringValue('104');

    expect(a.valueUnit).toBe('PF');
    expect(a.valueNorm).toBe(100_000);
    expect(valuesEqual(a.valueNorm, a.valueUnit, b.valueNorm, b.valueUnit)).toBe(true);
    expect(valuesEqual(a.valueNorm, a.valueUnit, c.valueNorm, c.valueUnit)).toBe(true);
    expect(valuesEqual(a.valueNorm, a.valueUnit, d.valueNorm, d.valueUnit)).toBe(true);
    expect(a.aliases).toContain('104');
    expect(a.aliases).toContain('0.1uf');
  });

  it('normalizes equivalent resistance notations (4k7 = 4.7kΩ = 472 = 4700R)', () => {
    const a = normalizeEngineeringValue('4k7');
    const b = normalizeEngineeringValue('4.7kΩ');
    const c = normalizeEngineeringValue('4700R');
    const d = normalizeEngineeringValue('472', '电阻');

    expect(a.valueUnit).toBe('OHM');
    expect(a.valueNorm).toBe(4700);
    expect(valuesEqual(a.valueNorm, a.valueUnit, b.valueNorm, b.valueUnit)).toBe(true);
    expect(valuesEqual(a.valueNorm, a.valueUnit, c.valueNorm, c.valueUnit)).toBe(true);
    expect(valuesEqual(a.valueNorm, a.valueUnit, d.valueNorm, d.valueUnit)).toBe(true);
    expect(a.aliases).toContain('4.7k');
    expect(a.aliases).toContain('472');
  });

  it('normalizes inductance notations', () => {
    const a = normalizeEngineeringValue('4.7uH');
    const b = normalizeEngineeringValue('4R7', '电感');
    expect(a.valueUnit).toBe('NH');
    expect(a.valueNorm).toBe(4700);
    expect(valuesEqual(a.valueNorm, a.valueUnit, b.valueNorm, b.valueUnit)).toBe(true);
  });

  it('distinguishes milliohm (mΩ) from megaohm (MΩ)', () => {
    const r50m = normalizeEngineeringValue('50mΩ', '电阻');
    const r5m = normalizeEngineeringValue('5mΩ', '电阻');
    const r1M = normalizeEngineeringValue('1MΩ', '电阻');
    const r005 = normalizeEngineeringValue('0.05Ω', '电阻');
    expect(r50m.valueUnit).toBe('OHM');
    expect(r50m.valueNorm).toBeCloseTo(0.05, 6);
    expect(r5m.valueNorm).toBeCloseTo(0.005, 6);
    expect(r1M.valueNorm).toBe(1_000_000);
    expect(valuesEqual(r50m.valueNorm, r50m.valueUnit, r005.valueNorm, r005.valueUnit)).toBe(true);
    // Must NOT parse digits embedded inside IC model names (e.g. "226" inside INA226AIDGSR) as 22uF!
    expect(normalizeEngineeringValue('INA226AIDGSR').valueNorm).toBeNull();
  });

  it('detects equivalence query hints without misclassifying packages like 0603', () => {
    expect(detectEquivQuery('0603')).toBeNull();
    const hit = detectEquivQuery('0603 100nF');
    expect(hit).not.toBeNull();
    expect(hit?.norm.valueUnit).toBe('PF');
    expect(hit?.norm.valueNorm).toBe(100_000);
  });
});

describe('Package normalization', () => {
  it('strips EDA prefixes and metric suffixes from SMD footprints', () => {
    expect(normalizePackage('R0603')).toBe('0603');
    expect(normalizePackage('C0603')).toBe('0603');
    expect(normalizePackage('RES-SMD_0603-1608')).toBe('0603');
    expect(normalizePackage('LED0805')).toBe('0805');
    expect(normalizePackage('CAP-SMD_0402')).toBe('0402');
  });

  it('normalizes IC and Type-C packages', () => {
    expect(normalizePackage('SOT-223-3P')).toBe('SOT-223');
    expect(normalizePackage('SOT23-3L')).toBe('SOT-23');
    expect(normalizePackage('SOT-23-5')).toBe('SOT-23-5');
    expect(normalizePackage('SOIC-8')).toBe('SOP-8');
    expect(normalizePackage('SOP-8_L5.0-W4.0-P1.27')).toBe('SOP-8');
    expect(normalizePackage('ESOP-8_L4.9-W3.9-P1.27-EP')).toBe('SOP-8');
    expect(normalizePackage('MSOP-10_L3.0-W3.0-P0.50')).toBe('MSOP-10');
    expect(normalizePackage('LQFP-48_L7.0-W7.0')).toBe('LQFP-48');
    expect(normalizePackage('SMA_L4.3-W2.6-LS5.0-RD')).toBe('SMA');
    expect(normalizePackage('SOD-123FL_L2.8-W1.8')).toBe('SOD-123FL');
    expect(normalizePackage('CAP-SMD_BD6.3-L6.6-W6.6-FD')).toBe('SMD-D6.3');
    expect(normalizePackage('SMD-6.3*5.4MM')).toBe('SMD-D6.3');
    expect(normalizePackage('CAP-SMD_BD5.0-L5.3-W5.3-FD')).toBe('SMD-D5');
    expect(normalizePackage('SMD-5*5.4MM')).toBe('SMD-D5');
    expect(normalizePackage('USB-C-SMD_16P')).toBe('TYPE-C-16P');
    expect(normalizePackage('SMD-16P')).toBe('TYPE-C-16P');
    expect(normalizePackage('IND-SMD_L4.0-W4.0_NR4018T')).toBe('IND-4X4');
    expect(normalizePackage('SMD-4020')).toBe('IND-4X4');
    expect(normalizePackage('IND-SMD_L6.0-W6.0')).toBe('IND-6X6');
    expect(normalizePackage('6045')).toBe('IND-6X6');
    expect(normalizePackage('CRYSTAL-SMD_4P-L3.2-W2.5-BL')).toBe('XTAL-3225');
    expect(normalizePackage('3225-4脚')).toBe('XTAL-3225');
  });

  it('never mis-parses JEDEC semiconductor MPNs (1N4148W / 1N5822 / 2N7002) as nF capacitors', () => {
    expect(normalizeEngineeringValue('1N4148W 续流二极管').valueUnit).toBe('NONE');
    expect(normalizeEngineeringValue('1N5822').valueUnit).toBe('NONE');
    expect(normalizeEngineeringValue('2N7002 MOSFET').valueUnit).toBe('NONE');
    expect(normalizeEngineeringValue('100n').valueNorm).toBe(100_000);
    expect(normalizeEngineeringValue('4n7').valueNorm).toBe(4_700);
  });
});

describe('Messy e-commerce title parser', () => {
  it('parses PDD capacitor title', () => {
    const r = parsePartTitle('【买10送1】0603贴片电容 100nF 0.1uF 104 50V X7R 100个/包 拼多多 ¥2.0');
    expect(r.category).toBe('电容');
    expect(r.pkgNorm).toBe('0603');
    expect(r.valueUnit).toBe('PF');
    expect(r.valueNorm).toBe(100_000);
    expect(r.qty).toBe(100);
    expect(r.unitPrice).toBeCloseTo(0.02, 4);
    expect(r.channel).toBe('拼多多');
    expect(r.name).not.toContain('买10送1');
  });

  it('parses Taobao Type-C connector title', () => {
    const r = parsePartTitle('TYPE-C 16P母座 贴片USB充电口接口 20只 淘宝 ¥7.0');
    expect(r.category).toBe('接插件');
    expect(r.pkgNorm).toBe('TYPE-C-16P');
    expect(r.qty).toBe(20);
    expect(r.unitPrice).toBeCloseTo(0.35, 4);
    expect(r.channel).toBe('淘宝');
  });

  it('parses LCSC resistor title with C-code', () => {
    const r = parsePartTitle('C25804 0603 10kΩ 1% 贴片电阻 50个 嘉立创 ¥0.5');
    expect(r.category).toBe('电阻');
    expect(r.lcscCode).toBe('C25804');
    expect(r.channel).toBe('嘉立创');
    expect(r.pkgNorm).toBe('0603');
    expect(r.valueUnit).toBe('OHM');
    expect(r.valueNorm).toBe(10_000);
    expect(r.qty).toBe(50);
  });

  it('parses AMS1117 LDO title', () => {
    const r = parsePartTitle('AMS1117-3.3V SOT-223 低压差稳压芯片 20片 淘宝 ¥5');
    expect(r.category).toBe('芯片 IC');
    expect(r.pkgNorm).toBe('SOT-223');
    expect(r.qty).toBe(20);
    expect(r.unitPrice).toBeCloseTo(0.25, 4);
  });
});

describe('LCSC bag QR & barcode parser', () => {
  it('parses LCSC structured bag QR code', () => {
    const r = parseComponentBarcode('{pbn:PICK240101,on:SO240101,pc:C25804,pm:0603WAF1002T5E,qty:100,mc:001}');
    expect(r.kind).toBe('lcsc_bag');
    expect(r.lcscCode).toBe('C25804');
    expect(r.qty).toBe(100);
    expect(r.model).toBe('0603WAF1002T5E');
  });

  it('parses direct C-code barcode', () => {
    const r = parseComponentBarcode('C6186');
    expect(r.kind).toBe('lcsc_code');
    expect(r.lcscCode).toBe('C6186');
    expect(r.qty).toBeNull();
  });

  it('parses PartDesk printed label QR code (compact and legacy)', () => {
    const r1 = parseComponentBarcode('PD:prt_abc123');
    expect(r1.kind).toBe('partdesk_part');
    expect(r1.partId).toBe('prt_abc123');

    const r2 = parseComponentBarcode('partdesk:part:prt_abc123');
    expect(r2.kind).toBe('partdesk_part');
    expect(r2.partId).toBe('prt_abc123');
  });
});
