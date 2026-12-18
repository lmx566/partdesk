/**
 * Normalize EDA & e-commerce footprint/package names into canonical identifiers.
 * Note: EasyEDA Pro footprints extensively use underscores (`SMA_L4.3`, `SOP-8_L5.0`,
 * `CAP-SMD_BD6.3-L6.6`), so we use non-alphanumeric boundaries `(?:^|[^A-Z0-9])`
 * instead of `\b` (which treats `_` as a word character).
 */
export function normalizePackage(raw: string): string {
  const input = (raw || '').trim().toUpperCase();
  if (!input) return '';

  // 1. Standard Imperial SMD passive sizes (0201..2512)
  // Avoid matching metric 1608/2012 inside "0603-1608" by matching imperial codes first
  const smdMatch = input.match(
    /(?:^|[^0-9])(0201|0402|0603|0805|1206|1210|1812|2010|2512)(?:$|[^0-9])/
  );
  if (smdMatch) {
    return smdMatch[1];
  }

  // 2. SMD Aluminum Electrolytic Capacitors by body diameter:
  //    EasyEDA: CAP-SMD_BD6.3-L6.6-W6.6-FD / CAP-SMD_BD5.0-L5.3-W5.3
  //    LCSC:    SMD-6.3*5.4MM / SMD-5*5.4MM / SMD,D6.3XL5.4MM
  const elecBd = input.match(/(?:CAP-SMD_BD|SMD[,_-]D?)(\d+(?:\.\d+)?)(?:[^0-9]|$)/);
  if (elecBd && (input.includes('CAP-SMD') || input.includes('MM') || input.includes('*') || input.includes('X'))) {
    const dia = String(parseFloat(elecBd[1]));
    return `SMD-D${dia}`;
  }

  // 3. Type-C connectors
  if (input.includes('TYPE-C') || input.includes('TYPEC') || input.includes('USB-C') || input.includes('USBC')) {
    if (input.includes('16P')) return 'TYPE-C-16P';
    if (input.includes('24P')) return 'TYPE-C-24P';
    if (input.includes('6P')) return 'TYPE-C-6P';
    return 'TYPE-C';
  }
  if (/^SMD-?16P$/.test(input)) return 'TYPE-C-16P';

  // 4. SOT-223 / SOT-89 / SOT-23 family
  if (/SOT-?223/.test(input)) return 'SOT-223';
  if (/SOT-?89/.test(input)) return 'SOT-89';
  const sot23 = input.match(/SOT-?23-?([356])/);
  if (sot23) {
    return sot23[1] === '3' ? 'SOT-23' : `SOT-23-${sot23[1]}`;
  }
  if (/SOT-?23/.test(input)) return 'SOT-23';

  // 5. TO packages
  const toPkg = input.match(/(?:^|[^A-Z0-9])(TO-?(?:92|220|252|263))(?:$|[^A-Z0-9])/);
  if (toPkg) return toPkg[1].replace(/^TO(\d)/, 'TO-$1');

  // 6. IC packages: ESOP / SOIC / SOP / TSSOP / SSOP / MSOP / QFN / LQFP / DIP / DFN / BGA
  const soic = input.match(/(?:^|[^A-Z0-9])(?:ESOP|SOIC|SOP|SO)-?(\d+)(?:$|[^A-Z0-9])/);
  if (soic) return `SOP-${soic[1]}`;

  const icFamily = input.match(
    /(?:^|[^A-Z0-9])(TSSOP|SSOP|MSOP|QFN|WQFN|LQFP|TQFP|QFP|DFN|DIP|PDIP|BGA)-?(\d+)(?:$|[^A-Z0-9])/
  );
  if (icFamily) {
    const fam = icFamily[1] === 'WQFN' ? 'QFN' : icFamily[1] === 'PDIP' ? 'DIP' : icFamily[1];
    return `${fam}-${icFamily[2]}`;
  }

  // 7. Diode SMD packages: SOD-123 / SOD-123FL / SOD-323 / SMA / SMB / SMC
  const sod = input.match(/(?:^|[^A-Z0-9])SOD-?(123FL|123F|123|323|523)(?:$|[^A-Z0-9])/);
  if (sod) return `SOD-${sod[1].replace(/^123F$/, '123FL')}`;

  const smDiode = input.match(/(?:^|[^A-Z0-9])(SMA|SMB|SMC|DO-214A[ABC]?)(?:$|[^A-Z0-9])/);
  if (smDiode) return smDiode[1];

  // 8. SMD Power Inductors by XY pad footprint (e.g. IND-SMD_L4.0-W4.0_NR4018T <-> SMD-4020 -> IND-4X4,
  //    IND-SMD_L6.0-W6.0 <-> SWPA6045 / 6045 -> IND-6X6)
  const indLw = input.match(/IND-SMD_L(\d+(?:\.\d+)?)-W(\d+(?:\.\d+)?)/);
  if (indLw) {
    const l = Math.round(parseFloat(indLw[1]));
    const w = Math.round(parseFloat(indLw[2]));
    return `IND-${l}X${w}`;
  }
  const indCode = input.match(
    /(?:^|[^A-Z0-9])(?:NR|SWPA|CD|SMD-?)?(3010|3012|3015|4012|4018|4020|4026|4030|5020|5030|5040|6020|6028|6045|8040)(?:$|[^0-9])/
  );
  if (indCode) {
    const xy = parseInt(indCode[1].slice(0, 2), 10) / 10;
    return `IND-${xy}X${xy}`;
  }

  // 9. SMD Crystal packages (e.g. CRYSTAL-SMD_4P-L3.2-W2.5 <-> 3225-4脚 -> XTAL-3225)
  if (
    (input.includes('CRYSTAL') && input.includes('L3.2') && input.includes('W2.5')) ||
    /(?:^|[^0-9])3225(?:$|[^0-9])/.test(input)
  ) {
    return 'XTAL-3225';
  }
  if (
    (input.includes('CRYSTAL') && input.includes('L5.0') && input.includes('W3.2')) ||
    /(?:^|[^0-9])5032(?:$|[^0-9])/.test(input)
  ) {
    return 'XTAL-5032';
  }

  // 10. Pin headers
  if (/2\.54/.test(input) && /(HDR|HEADER|排针|排母|PIN)/.test(input)) {
    return 'HDR-2.54';
  }

  return input.replace(/\s+/g, '-');
}
