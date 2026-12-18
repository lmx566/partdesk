import {
  normalizeEngineeringValue,
  normalizePackage,
  type LcscProductDTO,
  type PartCategory,
} from '@partdesk/shared';

function mapCatalogToCategory(catalogName: string, title: string): PartCategory {
  const txt = `${catalogName} ${title}`;
  if (/电容|MLCC|Capacitor/i.test(txt)) return '电容';
  if (/电阻|Resistor/i.test(txt)) return '电阻';
  if (/电感|磁珠|Inductor|Bead/i.test(txt)) return '电感';
  if (/LED|发光二极管|二极管|肖特基|稳压管|TVS|ESD|Diode/i.test(txt)) return '二极管/LED';
  if (/MOS|三极管|晶体管|Transistor|MOSFET/i.test(txt)) return 'MOS/三极管';
  if (/连接器|接插件|Type-?C|USB|排针|排母|开关|按键|端子|Connector|Switch/i.test(txt)) return '接插件';
  if (/模块|模组|开发板|传感器|Sensor|Module|ESP32|WiFi/i.test(txt)) return '模块';
  if (/芯片|稳压|LDO|DC-DC|MCU|单片机|运放|驱动|电源|IC|Regulator|Amplifier|Interface/i.test(txt)) return '芯片 IC';
  return '其他';
}

function extractUnitPriceFromPriceList(priceList: unknown, fallback = 0): number {
  if (!Array.isArray(priceList) || priceList.length === 0) return fallback;
  const first = priceList[0] as Record<string, unknown>;
  const raw = first.price ?? first.productPrice ?? first.cnyPrice ?? fallback;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? Number(num.toFixed(4)) : fallback;
}

function mapProProduct(p: Record<string, any>): LcscProductDTO {
  const code = String(p.code || '').toUpperCase();
  const model = String(p.model || p.device_info?.attributes?.['Manufacturer Part'] || '').trim();
  const rawName = String(p.name || p.desc || '').trim();
  const catalogName = String(p.catalogName || p.catalogNameEn || '').trim();
  const brand = String(p.brandName || p.device_info?.attributes?.Manufacturer || '').trim();
  const pkgRaw = String(
    p.standard || p.device_info?.attributes?.['Supplier Footprint'] || ''
  ).trim();
  const pkgNorm = normalizePackage(pkgRaw);
  const category = mapCatalogToCategory(catalogName, `${model} ${rawName}`);

  // Build readable display name
  const displayName =
    category === '电阻' || category === '电容' || category === '电感'
      ? `${pkgNorm ? `${pkgNorm} ` : ''}${rawName || model}`.trim()
      : model
        ? rawName && !rawName.includes(model)
          ? `${model} ${rawName}`.slice(0, 48)
          : model
        : rawName || code;

  // Extract normalized engineering value if available
  const norm = normalizeEngineeringValue(`${rawName} ${p.desc || ''}`, category);
  let valueRaw = norm.valueNorm !== null ? norm.display : '';
  if (!valueRaw) {
    const attrs = (p.device_info?.attributes || {}) as Record<string, string>;
    valueRaw =
      attrs['Resistance'] ||
      attrs['Capacitance'] ||
      attrs['Inductance'] ||
      attrs['Output Voltage'] ||
      attrs['Value'] ||
      '';
  }

  const imageStr = String(p.image || '');
  const rawImage = imageStr ? imageStr.split('<$>')[0].trim() : '';
  const imageUrl = rawImage.startsWith('//')
    ? `https:${rawImage}`
    : rawImage.startsWith('/')
      ? `https://alimg.szlcsc.com${rawImage}`
      : rawImage;

  const rawPdf = String(
    p.pdfFileUrl || p.pdfHtmlUrl || p.device_info?.attributes?.Datasheet || ''
  ).trim();
  const datasheetUrl = rawPdf.startsWith('//')
    ? `https:${rawPdf}`
    : rawPdf.startsWith('/')
      ? `https://atta.szlcsc.com${rawPdf}`
      : rawPdf;

  const lcscUrl = p.id
    ? `https://item.szlcsc.com/${p.id}.html`
    : `https://so.szlcsc.com/global.html?k=${encodeURIComponent(code)}`;

  return {
    lcscCode: code,
    name: displayName,
    model,
    category,
    catalogName,
    valueRaw,
    pkgRaw,
    pkgNorm,
    brand,
    unitPrice: extractUnitPriceFromPriceList(p.priceList, 0),
    stock: Number(p.stockNumber || 0),
    imageUrl,
    datasheetUrl,
    lcscUrl,
    desc: String(p.desc || rawName || ''),
  };
}

/**
 * Search LCSC / EasyEDA Pro public catalog by C-code or Chinese/English keyword.
 */
export async function searchLcscCatalog(keyword: string, limit = 8): Promise<LcscProductDTO[]> {
  const q = keyword.trim();
  if (!q) return [];

  const body = new URLSearchParams({
    keyword: q,
    currPage: '1',
    pageSize: String(Math.min(Math.max(limit, 1), 20)),
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://pro.lceda.cn/api/eda/product/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0 PartDesk/1.0',
      },
      body: body.toString(),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`立创接口响应异常 (${res.status})`);
    const json = (await res.json()) as {
      result?: { productList?: Array<Record<string, any>> };
    };
    const list = json?.result?.productList ?? [];
    return list.map(mapProProduct).filter((p) => Boolean(p.lcscCode));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch exact product detail by LCSC code (e.g. C25804).
 * Uses EasyEDA Pro search first (Chinese + RMB), falls back to wmsc.lcsc.com.
 */
export async function fetchLcscByCode(codeInput: string): Promise<LcscProductDTO | null> {
  const code = codeInput.trim().toUpperCase();
  if (!/^C\d{4,9}$/.test(code)) return null;

  try {
    const hits = await searchLcscCatalog(code, 5);
    const exact = hits.find((h) => h.lcscCode.toUpperCase() === code) || hits[0];
    if (exact) return exact;
  } catch {
    // Fallback below
  }

  // Fallback to wmsc.lcsc.com
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(
      `https://wmsc.lcsc.com/ftps/wm/product/detail?productCode=${encodeURIComponent(code)}`,
      { signal: controller.signal }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { result?: Record<string, any> };
    const d = json?.result;
    if (!d || !d.productCode) return null;

    const pkgRaw = String(d.encapStandard || '').trim();
    const pkgNorm = normalizePackage(pkgRaw);
    const catalogName = String(d.catalogName || d.parentCatalogName || '');
    const model = String(d.productModel || '');
    const title = String(d.productNameEn || model || code);
    const category = mapCatalogToCategory(catalogName, title);
    const norm = normalizeEngineeringValue(title, category);

    return {
      lcscCode: String(d.productCode).toUpperCase(),
      name: model ? `${model} ${title}`.slice(0, 48) : title,
      model,
      category,
      catalogName,
      valueRaw: norm.valueNorm !== null ? norm.display : '',
      pkgRaw,
      pkgNorm,
      brand: String(d.brandNameEn || ''),
      unitPrice: Number(d.productPriceList?.[0]?.usdPrice || 0) * 7.2,
      stock: Number(d.stockNumber || 0),
      imageUrl: String(d.productImages?.[0] || ''),
      datasheetUrl: String(d.pdfUrl || ''),
      lcscUrl: `https://so.szlcsc.com/global.html?k=${encodeURIComponent(code)}`,
      desc: title,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
