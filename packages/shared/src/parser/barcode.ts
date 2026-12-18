export interface ParsedBarcodeResult {
  raw: string;
  lcscCode: string;
  partId: string;
  qty: number | null;
  model: string;
  orderNo: string;
  kind: 'partdesk_part' | 'lcsc_bag' | 'lcsc_code' | 'generic';
}

/**
 * Parse PartDesk self-printed QR labels, LCSC / JLC bag QR codes, and general component barcodes.
 */
export function parseComponentBarcode(rawInput: string): ParsedBarcodeResult {
  const raw = (rawInput || '').trim();
  if (!raw) {
    return { raw: '', lcscCode: '', partId: '', qty: null, model: '', orderNo: '', kind: 'generic' };
  }

  // 0. PartDesk printed label QR (compact PD:prt_xxxx or legacy partdesk:part:prt_xxxx)
  const pdMatch = raw.match(/^(?:PD:|partdesk:part:)([a-zA-Z0-9_-]+)$/i);
  if (pdMatch) {
    return {
      raw,
      lcscCode: '',
      partId: pdMatch[1],
      qty: null,
      model: '',
      orderNo: '',
      kind: 'partdesk_part',
    };
  }

  // 1. LCSC bag structured QR ({pc:C25804,pm:...,qty:100} or JSON or query string)
  const pcMatch = raw.match(/["']?pc["']?\s*[:=]\s*["']?(C\d{4,9})["']?/i);
  if (pcMatch) {
    const qtyMatch = raw.match(/["']?qty["']?\s*[:=]\s*["']?(\d+)["']?/i);
    const pmMatch = raw.match(/["']?pm["']?\s*[:=]\s*["']?([^,"'&}\s]+)["']?/i);
    const onMatch = raw.match(/["']?on["']?\s*[:=]\s*["']?([^,"'&}\s]+)["']?/i);
    return {
      raw,
      lcscCode: pcMatch[1].toUpperCase(),
      partId: '',
      qty: qtyMatch ? parseInt(qtyMatch[1], 10) : null,
      model: pmMatch ? pmMatch[1].trim() : '',
      orderNo: onMatch ? onMatch[1].trim() : '',
      kind: 'lcsc_bag',
    };
  }

  // 2. Direct LCSC code (e.g. C25804) or URL containing productCode=C25804
  const directCode =
    raw.match(/^(C\d{4,9})$/i) ||
    raw.match(/productCode=(C\d{4,9})/i) ||
    raw.match(/\b(C\d{4,9})\b/i);
  if (directCode) {
    const qtyMatch = raw.match(/(?:qty|数量)\s*[:=]\s*(\d+)/i);
    return {
      raw,
      lcscCode: directCode[1].toUpperCase(),
      partId: '',
      qty: qtyMatch ? parseInt(qtyMatch[1], 10) : null,
      model: '',
      orderNo: '',
      kind: 'lcsc_code',
    };
  }

  return {
    raw,
    lcscCode: '',
    partId: '',
    qty: null,
    model: raw,
    orderNo: '',
    kind: 'generic',
  };
}
