import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Printer, X } from 'lucide-react';
import type { PartDTO } from '@partdesk/shared';

interface LabelPrintModalProps {
  parts: PartDTO[];
  title?: string;
  onClose: () => void;
}

type PresetId =
  | 'thermal-30x15'
  | 'thermal-30x20'
  | 'thermal-40x30'
  | 'thermal-50x30'
  | 'a4-45x22'
  | 'a4-60x30';

interface LabelSpec {
  id: PresetId;
  label: string;
  mode: 'thermal' | 'a4';
  widthMm: number;
  heightMm: number;
  a4Cols?: number;
  padMm: number;
  qrMm: number;
  tier: 'micro' | 'compact' | 'standard' | 'wide';
}

const PRESETS: Record<PresetId, LabelSpec> = {
  'thermal-30x15': {
    id: 'thermal-30x15',
    label: '热敏 30×15mm（小抽屉边）',
    mode: 'thermal',
    widthMm: 30,
    heightMm: 15,
    padMm: 1,
    qrMm: 8.2,
    tier: 'micro',
  },
  'thermal-30x20': {
    id: 'thermal-30x20',
    label: '热敏 30×20mm（小分格盒）',
    mode: 'thermal',
    widthMm: 30,
    heightMm: 20,
    padMm: 1.2,
    qrMm: 10,
    tier: 'compact',
  },
  'thermal-40x30': {
    id: 'thermal-40x30',
    label: '热敏 40×30mm（标准贴纸）',
    mode: 'thermal',
    widthMm: 40,
    heightMm: 30,
    padMm: 1.8,
    qrMm: 13.5,
    tier: 'standard',
  },
  'thermal-50x30': {
    id: 'thermal-50x30',
    label: '热敏 50×30mm（零件袋）',
    mode: 'thermal',
    widthMm: 50,
    heightMm: 30,
    padMm: 2,
    qrMm: 14.5,
    tier: 'wide',
  },
  'a4-45x22': {
    id: 'a4-45x22',
    label: 'A4 不干胶 45×22mm（4 列）',
    mode: 'a4',
    widthMm: 45,
    heightMm: 22,
    a4Cols: 4,
    padMm: 1.4,
    qrMm: 11.5,
    tier: 'compact',
  },
  'a4-60x30': {
    id: 'a4-60x30',
    label: 'A4 不干胶 60×30mm（3 列）',
    mode: 'a4',
    widthMm: 60,
    heightMm: 30,
    a4Cols: 3,
    padMm: 2,
    qrMm: 15,
    tier: 'wide',
  },
};

function getPrimaryHeadline(part: PartDTO, highlightValue: boolean): { main: string; sub: string } {
  const isPassive =
    part.category === '电阻' || part.category === '电容' || part.category === '电感';
  if (highlightValue && isPassive && part.valueRaw) {
    return { main: part.valueRaw, sub: part.name };
  }
  return { main: part.name, sub: part.valueRaw || part.category };
}

export function LabelPrintModal({ parts, title, onClose }: LabelPrintModalProps) {
  const isNarrow = typeof window !== 'undefined' && window.innerWidth < 640;
  const [presetId, setPresetId] = useState<PresetId>('thermal-40x30');
  const [zoom, setZoom] = useState<1 | 1.5 | 2>(() => (isNarrow ? 1 : 1.5));
  const [showQr, setShowQr] = useState(true);
  const [showLoc, setShowLoc] = useState(true);
  const [showPkg, setShowPkg] = useState(true);
  const [showLcsc, setShowLcsc] = useState(true);
  const [highlightValue, setHighlightValue] = useState(true);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const printRootRef = useRef<HTMLDivElement>(null);

  const spec = PRESETS[presetId];

  // Generate compact high-contrast QR codes (PD:<id> fits QR Version 1-2, crisp even at 10mm)
  useEffect(() => {
    let active = true;
    const generate = async () => {
      const next: Record<string, string> = {};
      for (const p of parts) {
        try {
          next[p.id] = await QRCode.toDataURL(`PD:${p.id}`, {
            width: 180,
            margin: 0,
            errorCorrectionLevel: 'M',
            color: { dark: '#000000', light: '#ffffff' },
          });
        } catch {
          // ignore
        }
      }
      if (active) setQrMap(next);
    };
    if (parts.length > 0) void generate();
    return () => {
      active = false;
    };
  }, [parts]);

  // Print via an isolated hidden iframe so Chrome paginates cleanly with zero overlap
  const handlePrint = () => {
    const rootEl = printRootRef.current;
    if (!rootEl) return;

    const existing = document.getElementById('partdesk-print-iframe');
    if (existing) existing.remove();

    const iframe = document.createElement('iframe');
    iframe.id = 'partdesk-print-iframe';
    iframe.style.position = 'fixed';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) return;

    const pageCss =
      spec.mode === 'thermal'
        ? `@page { size: ${spec.widthMm}mm ${spec.heightMm}mm; margin: 0; }`
        : `@page { size: A4 portrait; margin: 8mm; }`;

    const containerCss =
      spec.mode === 'thermal'
        ? `.sheet { display: block; margin: 0; padding: 0; }
           .print-label-thermal { border: none !important; margin: 0 !important; break-after: page; page-break-after: always; }
           .print-label-thermal:last-child { break-after: auto; page-break-after: auto; }`
        : `.sheet { display: grid; grid-template-columns: repeat(${spec.a4Cols || 3}, ${spec.widthMm}mm); gap: 2mm; }
           .print-label-a4 { border: 0.25mm dashed #999 !important; break-inside: avoid; page-break-inside: avoid; }`;

    doc.open();
    doc.write(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${title || 'PartDesk 标签'}</title>
<style>
  ${pageCss}
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
  .flex { display: flex; }
  .flex-col { flex-direction: column; }
  .flex-1 { flex: 1 1 0%; }
  .items-center { align-items: center; }
  .items-end { align-items: flex-end; }
  .items-baseline { align-items: baseline; }
  .justify-between { justify-content: space-between; }
  .shrink-0 { flex-shrink: 0; }
  .min-w-0 { min-width: 0; }
  .min-h-0 { min-height: 0; }
  .h-full { height: 100%; }
  .gap-1 { gap: 4px; }
  .gap-1\\.5 { gap: 6px; }
  .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .font-bold { font-weight: 700; }
  .font-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
  .leading-none { line-height: 1; }
  .space-y-0\\.5 > * + * { margin-top: 2px; }
  ${containerCss}
</style>
</head>
<body>
  <div class="sheet">${rootEl.innerHTML}</div>
</body>
</html>`);
    doc.close();

    const triggerPrint = () => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => iframe.remove(), 1000);
    };

    const imgs = Array.from(doc.images);
    if (imgs.every((img) => img.complete)) {
      setTimeout(triggerPrint, 60);
    } else {
      let left = imgs.filter((img) => !img.complete).length;
      const done = () => {
        left--;
        if (left <= 0) setTimeout(triggerPrint, 60);
      };
      imgs.forEach((img) => {
        if (!img.complete) {
          img.onload = done;
          img.onerror = done;
        }
      });
    }
  };

  if (parts.length === 0) return null;

  const renderLabel = (p: PartDTO) => {
    const { main, sub } = getPrimaryHeadline(p, highlightValue);
    const locText = p.slotCode || p.containerName;
    const qrSrc = showQr ? qrMap[p.id] : undefined;
    const commonBoxStyle: React.CSSProperties = {
      width: `${spec.widthMm}mm`,
      height: `${spec.heightMm}mm`,
      padding: `${spec.padMm}mm`,
      boxSizing: 'border-box',
      overflow: 'hidden',
      backgroundColor: '#ffffff',
      color: '#000000',
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
    };

    const className =
      spec.mode === 'thermal'
        ? 'print-label-thermal border border-neutral-300 flex flex-col justify-between shrink-0'
        : 'print-label-a4 border border-dashed border-neutral-400 flex flex-col justify-between shrink-0';

    const isPassive =
      p.category === '电阻' || p.category === '电容' || p.category === '电感';
    const topRightTag = highlightValue && isPassive && showPkg && p.pkgRaw ? p.pkgRaw : '';

    // TIER 1: Micro (30×15mm) -> Full-width top model line + bottom metadata & 8.2mm QR
    if (spec.tier === 'micro') {
      return (
        <div key={p.id} style={commonBoxStyle} className={className}>
          {/* Full-width top title */}
          <div
            className="flex items-baseline justify-between gap-1 shrink-0"
            style={{ borderBottom: '0.2mm solid #222', paddingBottom: '0.5mm', marginBottom: '0.6mm' }}
          >
            <span className="font-bold truncate" style={{ fontSize: '7pt', lineHeight: 1.15 }}>
              {main}
            </span>
            {topRightTag && (
              <span className="font-mono shrink-0" style={{ fontSize: '5.5pt', color: '#222' }}>
                {topRightTag}
              </span>
            )}
          </div>
          {/* Bottom split */}
          <div className="flex items-center justify-between flex-1 min-h-0" style={{ gap: '1mm' }}>
            <div className="min-w-0 flex-1 flex flex-col justify-between h-full">
              <div className="truncate font-mono" style={{ fontSize: '5.5pt', lineHeight: 1.2, color: '#111' }}>
                {[showPkg && !topRightTag && p.pkgRaw, sub !== main ? sub : ''].filter(Boolean).join(' · ')}
              </div>
              <div className="truncate font-mono" style={{ fontSize: '5.2pt', lineHeight: 1.15, color: '#444' }}>
                {[showLoc && locText, showLcsc && p.lcscCode].filter(Boolean).join(' · ')}
              </div>
            </div>
            {qrSrc && (
              <img
                src={qrSrc}
                alt="QR"
                style={{ width: `${spec.qrMm}mm`, height: `${spec.qrMm}mm`, flexShrink: 0 }}
              />
            )}
          </div>
        </div>
      );
    }

    // TIER 2: Compact (30×20mm / A4 45×22mm) -> Full-width top title (up to 2 lines!) + bottom left specs & right QR
    if (spec.tier === 'compact') {
      const isA4Compact = spec.widthMm >= 40;
      return (
        <div key={p.id} style={commonBoxStyle} className={className}>
          {/* Full-width top model/name */}
          <div
            className="flex items-baseline justify-between gap-1 shrink-0"
            style={{ borderBottom: '0.25mm solid #222', paddingBottom: '0.7mm', marginBottom: '0.8mm' }}
          >
            <div
              className="font-bold"
              style={{
                fontSize: isA4Compact ? '8pt' : '7pt',
                lineHeight: 1.18,
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                wordBreak: 'break-all',
              }}
            >
              {main}
            </div>
            {topRightTag && (
              <span className="font-mono font-bold shrink-0" style={{ fontSize: '6.5pt', color: '#222' }}>
                {topRightTag}
              </span>
            )}
          </div>

          {/* Bottom: Left metadata + Right QR */}
          <div className="flex items-end justify-between flex-1 min-h-0" style={{ gap: '1.2mm' }}>
            <div className="min-w-0 flex-1 flex flex-col justify-between h-full">
              {showPkg && !topRightTag && p.pkgRaw && (
                <div className="font-mono font-bold truncate" style={{ fontSize: '6pt', lineHeight: 1.2 }}>
                  {p.pkgRaw}
                </div>
              )}
              {sub && sub !== main && (
                <div className="truncate font-mono" style={{ fontSize: '5.8pt', lineHeight: 1.2, color: '#222' }}>
                  {sub}
                </div>
              )}
              <div className="truncate font-mono" style={{ fontSize: '5.4pt', lineHeight: 1.15, color: '#444' }}>
                {[showLoc && locText, showLcsc && p.lcscCode].filter(Boolean).join(' · ')}
              </div>
            </div>

            {qrSrc && (
              <img
                src={qrSrc}
                alt="QR"
                style={{ width: `${spec.qrMm}mm`, height: `${spec.qrMm}mm`, flexShrink: 0 }}
              />
            )}
          </div>
        </div>
      );
    }

    // TIER 3 & 4: Standard (40×30mm) & Wide (50×30mm / A4 60×30mm) -> Full-width bold model header + bottom specs & QR
    const isWide = spec.tier === 'wide';
    return (
      <div key={p.id} style={commonBoxStyle} className={className}>
        {/* Full-width top model/name */}
        <div
          className="flex items-baseline justify-between gap-1.5 shrink-0"
          style={{
            borderBottom: '0.3mm solid #111',
            paddingBottom: '1mm',
            marginBottom: '1.2mm',
          }}
        >
          <div
            className="font-bold"
            style={{
              fontSize: isWide ? '9.5pt' : '8.5pt',
              lineHeight: 1.18,
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              wordBreak: 'break-word',
            }}
          >
            {main}
          </div>
          {topRightTag && (
            <span className="font-mono font-bold shrink-0" style={{ fontSize: '7.5pt', color: '#222' }}>
              {topRightTag}
            </span>
          )}
        </div>

        {/* Bottom split: Left specs + Right QR */}
        <div className="flex items-end justify-between flex-1 min-h-0" style={{ gap: '1.8mm' }}>
          <div className="min-w-0 flex-1 flex flex-col justify-between h-full">
            <div className="space-y-0.5">
              {showPkg && !topRightTag && p.pkgRaw && (
                <div className="font-mono font-bold truncate" style={{ fontSize: '7.5pt', lineHeight: 1.2 }}>
                  {p.pkgRaw}
                  <span style={{ fontWeight: 400, color: '#444', marginLeft: '1.5mm', fontSize: '6.5pt' }}>
                    {p.category}
                  </span>
                </div>
              )}
              {sub && sub !== main && (
                <div className="truncate font-mono" style={{ fontSize: '7pt', lineHeight: 1.2, color: '#222' }}>
                  {sub}
                </div>
              )}
            </div>

            <div className="space-y-0.5">
              {showLoc && locText && (
                <div className="font-mono font-bold truncate" style={{ fontSize: '6.8pt', lineHeight: 1.15 }}>
                  {locText}
                </div>
              )}
              {showLcsc && p.lcscCode && (
                <div className="font-mono truncate" style={{ fontSize: '6.2pt', lineHeight: 1.15, color: '#444' }}>
                  {p.lcscCode}
                </div>
              )}
            </div>
          </div>

          {qrSrc && (
            <img
              src={qrSrc}
              alt="QR"
              style={{ width: `${spec.qrMm}mm`, height: `${spec.qrMm}mm`, flexShrink: 0 }}
            />
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl max-h-[92vh] flex flex-col bg-[var(--card)] border border-[var(--border)] rounded shadow-xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <span className="font-semibold text-sm truncate">
              {title || '打印标签'}（{parts.length} 张）
            </span>
            <span className="text-xs font-mono text-[var(--muted)] shrink-0">
              {spec.widthMm} × {spec.heightMm} mm
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded hover-surface text-[var(--muted)] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Controls */}
        <div className="px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg)] space-y-2 text-xs shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[var(--muted)]">尺寸</span>
              <select
                value={presetId}
                onChange={(e) => setPresetId(e.target.value as PresetId)}
                className="px-2 py-1.5 rounded bg-[var(--card)] border border-[var(--border)] text-xs max-w-full"
              >
                {Object.values(PRESETS).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>

              <div className="inline-flex rounded border border-[var(--border)] bg-[var(--card)] p-0.5">
                {([1, 1.5, 2] as const).map((z) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => setZoom(z)}
                    className={`px-2.5 py-1 rounded-sm font-mono cursor-pointer ${
                      zoom === z
                        ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                        : 'text-[var(--muted)] hover-surface'
                    }`}
                  >
                    {z}×
                  </button>
                ))}
              </div>
            </div>

            <button
              onClick={handlePrint}
              className="px-3.5 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium flex items-center gap-1.5 cursor-pointer hover:opacity-90"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>打印 / 导出 PDF</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[var(--muted)]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={showQr}
                onChange={(e) => setShowQr(e.target.checked)}
                className="accent-[var(--primary)]"
              />
              <span>二维码</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={showLoc}
                onChange={(e) => setShowLoc(e.target.checked)}
                className="accent-[var(--primary)]"
              />
              <span>格位/位置</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={showPkg}
                onChange={(e) => setShowPkg(e.target.checked)}
                className="accent-[var(--primary)]"
              />
              <span>封装</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={showLcsc}
                onChange={(e) => setShowLcsc(e.target.checked)}
                className="accent-[var(--primary)]"
              />
              <span>立创编号</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={highlightValue}
                onChange={(e) => setHighlightValue(e.target.checked)}
                className="accent-[var(--primary)]"
              />
              <span>阻容突出参数值</span>
            </label>
          </div>
        </div>

        {/* Preview & Printable Root */}
        <div className="p-3 sm:p-6 overflow-auto flex-1 bg-[var(--bg)]">
          <div className="print-zoom-reset w-fit max-w-full" style={{ zoom }}>
            <div
              ref={printRootRef}
              id="partdesk-print-root"
              className={
                spec.mode === 'thermal'
                  ? 'print-thermal-container flex flex-wrap gap-3'
                  : isNarrow
                    ? 'flex flex-wrap gap-2'
                    : 'grid gap-1.5'
              }
              style={
                spec.mode === 'a4' && !isNarrow
                  ? {
                      gridTemplateColumns: `repeat(${spec.a4Cols || 3}, ${spec.widthMm}mm)`,
                    }
                  : undefined
              }
            >
              {parts.map(renderLabel)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
