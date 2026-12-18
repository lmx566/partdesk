import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, ImageUp, Sparkles, Trash2, X } from 'lucide-react';
import {
  PART_CATEGORIES,
  PURCHASE_CHANNELS,
  parseComponentBarcode,
  parsePartTitle,
  parseMultiLineTitles,
  type AiParsedPartDTO,
  type AppSettingsDTO,
  type ContainerDTO,
  type LcscProductDTO,
} from '@partdesk/shared';
import { api } from '../api/client';
import { BarcodeScanner } from './BarcodeScanner';
import { CameraCapture } from './CameraCapture';

export type QuickAddTab = 'scan' | 'ai' | 'parse' | 'manual' | 'samplebook' | 'batch';

const COMMON_RESISTORS = [
  '0Ω', '10Ω', '22Ω', '47Ω', '100Ω', '220Ω', '330Ω', '470Ω',
  '1kΩ', '2kΩ', '2.2kΩ', '3.3kΩ', '4.7kΩ', '5.1kΩ', '10kΩ', '20kΩ',
  '22kΩ', '33kΩ', '47kΩ', '100kΩ', '220kΩ', '470kΩ', '1MΩ', '10MΩ',
];
const POPULAR_RESISTORS = [
  '0Ω', '10Ω', '100Ω', '220Ω', '330Ω', '470Ω', '1kΩ', '2.2kΩ',
  '4.7kΩ', '5.1kΩ', '10kΩ', '22kΩ', '47kΩ', '100kΩ', '1MΩ',
];

const COMMON_CAPACITORS = [
  '10pF', '18pF', '22pF', '47pF', '100pF', '1nF', '2.2nF', '4.7nF',
  '10nF', '22nF', '47nF', '100nF', '220nF', '470nF', '1uF', '2.2uF',
  '4.7uF', '10uF', '22uF', '47uF',
];
const POPULAR_CAPACITORS = [
  '22pF', '100pF', '1nF', '10nF', '100nF', '1uF', '2.2uF', '4.7uF', '10uF', '22uF',
];

interface QuickAddModalProps {
  open: boolean;
  initialTab?: QuickAddTab;
  containers: ContainerDTO[];
  settings?: AppSettingsDTO;
  onOpenPart?: (partId: string) => void;
  onOpenSettings?: () => void;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export function QuickAddModal({
  open,
  initialTab = 'scan',
  containers,
  settings,
  onOpenPart,
  onOpenSettings,
  onClose,
  onNotify,
}: QuickAddModalProps) {
  const qc = useQueryClient();
  const defaultLoc =
    (settings?.defaultContainerId &&
    containers.some((c) => c.id === settings.defaultContainerId)
      ? settings.defaultContainerId
      : containers.find((c) => c.isInbox)?.id || containers[0]?.id) || '';
  const defaultCh = settings?.defaultChannel || '拼多多';

  const [tab, setTab] = useState<QuickAddTab>(initialTab);
  const [sessionCount, setSessionCount] = useState(0);
  const parseTextareaRef = useRef<HTMLTextAreaElement>(null);
  const manualNameRef = useRef<HTMLInputElement>(null);
  const aiFileRef = useRef<HTMLInputElement>(null);

  // AI tab state
  const [aiFile, setAiFile] = useState<File | null>(null);
  const [aiPreviewUrl, setAiPreviewUrl] = useState('');
  const [aiText, setAiText] = useState('');
  const [aiItems, setAiItems] = useState<Array<AiParsedPartDTO & { checked: boolean }>>([]);
  const [aiLoc, setAiLoc] = useState(defaultLoc);
  const [aiAutoLcsc, setAiAutoLcsc] = useState(true);
  const [aiBatchSyncing, setAiBatchSyncing] = useState(false);

  // Scan & LCSC tab state
  const [scanLoading, setScanLoading] = useState(false);
  const [autoAdd, setAutoAdd] = useState(false);
  const [lcscResults, setLcscResults] = useState<LcscProductDTO[]>([]);
  const [selectedLcsc, setSelectedLcsc] = useState<LcscProductDTO | null>(null);
  const [existingMatch, setExistingMatch] = useState<{
    id: string;
    name: string;
    qty: number;
  } | null>(null);
  const [sName, setSName] = useState('');
  const [sCat, setSCat] = useState<string>('电阻');
  const [sVal, setSVal] = useState('');
  const [sPkg, setSPkg] = useState('');
  const [sQty, setSQty] = useState('10');
  const [sPrice, setSPrice] = useState('0');
  const [sLcsc, setSLcsc] = useState('');
  const [sDatasheetUrl, setSDatasheetUrl] = useState('');
  const [sLoc, setSLoc] = useState(defaultLoc);

  // Parse tab state
  const [rawText, setRawText] = useState('');
  const [pName, setPName] = useState('');
  const [pCat, setPCat] = useState<string>('电阻');
  const [pVal, setPVal] = useState('');
  const [pPkg, setPPkg] = useState('');
  const [pQty, setPQty] = useState('50');
  const [pPrice, setPPrice] = useState('0');
  const [pChannel, setPChannel] = useState<string>('拼多多');
  const [pLcsc, setPLcsc] = useState('');
  const [pLoc, setPLoc] = useState(defaultLoc);

  // Manual tab state
  const [mName, setMName] = useState('');
  const [mQty, setMQty] = useState('10');
  const [mVal, setMVal] = useState('');
  const [mPkg, setMPkg] = useState('');
  const [mCat, setMCat] = useState<string>('模块');
  const [mChannel, setMChannel] = useState<string>('拼多多');
  const [mLoc, setMLoc] = useState(defaultLoc);

  // Batch tab state
  const [batchText, setBatchText] = useState('');
  const [batchLoc, setBatchLoc] = useState(defaultLoc);

  // Sample book tab state (E24 SMD Resistors / MLCC Capacitors)
  const [sbType, setSbType] = useState<'res' | 'cap'>('res');
  const [sbPkg, setSbPkg] = useState<'0402' | '0603' | '0805' | '1206'>('0603');
  const [sbQty, setSbQty] = useState('50');
  const [sbPrice, setSbPrice] = useState('0.01');
  const [sbChannel, setSbChannel] = useState<string>(defaultCh);
  const [sbLoc, setSbLoc] = useState(defaultLoc);
  const [sbSelected, setSbSelected] = useState<string[]>(POPULAR_RESISTORS);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setSessionCount(0);
      if (settings) {
        setAutoAdd(settings.scanAutoAdd);
        setPChannel(settings.defaultChannel);
        setMChannel(settings.defaultChannel);
      }
      if (defaultLoc) {
        setSLoc(defaultLoc);
        setPLoc(defaultLoc);
        setMLoc(defaultLoc);
        setBatchLoc(defaultLoc);
        setSbLoc(defaultLoc);
        setAiLoc(defaultLoc);
      }
    }
  }, [open, initialTab, settings, defaultLoc]);

  useEffect(() => {
    if (defaultLoc) {
      setSLoc((v) => v || defaultLoc);
      setPLoc((v) => v || defaultLoc);
      setMLoc((v) => v || defaultLoc);
      setBatchLoc((v) => v || defaultLoc);
    }
  }, [defaultLoc]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (tab !== 'ai') return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) {
            setAiFile(f);
            setAiPreviewUrl((prev) => {
              if (prev) URL.revokeObjectURL(prev);
              return URL.createObjectURL(f);
            });
          }
          break;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste);
    };
  }, [open, tab, onClose]);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['parts'] });
    qc.invalidateQueries({ queryKey: ['containers'] });
    qc.invalidateQueries({ queryKey: ['stats'] });
    qc.invalidateQueries({ queryKey: ['restock'] });
  };

  const createMut = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.createPart(payload),
    onSuccess: () => invalidateAll(),
  });

  const stockMut = useMutation({
    mutationFn: ({ id, delta }: { id: string; delta: number }) =>
      api.adjustStock(id, { delta, reason: 'restock' }),
    onSuccess: () => invalidateAll(),
  });

  const batchMut = useMutation({
    mutationFn: (items: Record<string, unknown>[]) => api.batchCreateParts(items),
    onSuccess: () => invalidateAll(),
  });

  const aiParseMut = useMutation({
    mutationFn: (override?: { file?: File | null; text?: string }) =>
      api.aiParseOrder({
        file: override ? override.file : aiFile,
        text: override ? override.text : aiText,
      }),
    onSuccess: (res) => {
      if (res.items.length === 0) {
        onNotify('未识别到元器件', 'error');
        return;
      }
      setAiItems((prev) => [...prev, ...res.items.map((i) => ({ ...i, checked: true }))]);
      onNotify(`新增识别 ${res.items.length} 项`);
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  if (!open) return null;

  const fillFromLcsc = (prod: LcscProductDTO, overrideQty?: number | null) => {
    setSelectedLcsc(prod);
    setSName(prod.name);
    setSCat(prod.category);
    setSVal(prod.valueRaw);
    setSPkg(prod.pkgRaw);
    setSPrice(String(prod.unitPrice));
    setSLcsc(prod.lcscCode);
    if (overrideQty && overrideQty > 0) setSQty(String(overrideQty));
    setSDatasheetUrl(prod.datasheetUrl || '');
  };

  const handleScanOrLookup = async (raw: string, fromScanner: boolean) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setScanLoading(true);
    setExistingMatch(null);
    setLcscResults([]);

    try {
      const parsed = parseComponentBarcode(trimmed);

      // Case 0: Self-printed PartDesk label QR -> jump straight to that part's drawer!
      if (parsed.kind === 'partdesk_part' && parsed.partId) {
        onClose();
        onOpenPart?.(parsed.partId);
        onNotify('已定位到器件');
        return;
      }

      // Case A: LCSC bag QR or exact C-code -> resolve directly
      if (parsed.lcscCode) {
        const res = await api.resolveScan(trimmed);
        const qty = res.parsed.qty ?? (parseInt(sQty, 10) || 10);

        if (res.existingPartId && res.existingPartName !== null && res.existingPartQty !== null) {
          setExistingMatch({
            id: res.existingPartId,
            name: res.existingPartName,
            qty: res.existingPartQty,
          });
        }

        if (res.product) {
          fillFromLcsc(res.product, qty);
        } else {
          setSLcsc(res.parsed.lcscCode);
          setSName(res.parsed.model || res.parsed.lcscCode);
          if (res.parsed.qty) setSQty(String(res.parsed.qty));
        }

        // Auto-stack on duplicate if configured in settings
        if (fromScanner && res.existingPartId && (autoAdd || settings?.scanOnDuplicateLcsc === 'stack')) {
          await stockMut.mutateAsync({ id: res.existingPartId, delta: qty });
          setSessionCount((c) => c + 1);
          onNotify(`${res.existingPartName} 已叠加 +${qty}`);
          return;
        }

        // Auto-add mode for rapid bag scanning
        if (fromScanner && autoAdd && res.product) {
          const created = await createMut.mutateAsync({
            name: res.product.name,
            category: res.product.category,
            valueRaw: res.product.valueRaw,
            pkgRaw: res.product.pkgRaw,
            qty,
            unitPrice: res.product.unitPrice,
            channel: '嘉立创',
            lcscCode: res.product.lcscCode,
            datasheetUrl: res.product.datasheetUrl || '',
            containerId: sLoc || null,
          });
          void api.syncPartLcsc(created.id, res.product.lcscCode).then(() => invalidateAll()).catch(() => {});
          setSessionCount((c) => c + 1);
          onNotify(`已自动入库 ${res.product.name} ×${qty}`);
        }
        return;
      }

      // Case B: General keyword -> search LCSC / EasyEDA Pro catalog
      const searchRes = await api.searchLcsc(trimmed, 6);
      if (searchRes.items.length > 0) {
        setLcscResults(searchRes.items);
        if (searchRes.items.length === 1) {
          fillFromLcsc(searchRes.items[0]);
        }
      } else {
        onNotify('立创库未找到匹配器件', 'error');
      }
    } catch (e) {
      onNotify((e as Error).message, 'error');
    } finally {
      setScanLoading(false);
    }
  };

  const submitScanned = async (keepOpen: boolean) => {
    const qty = Math.max(1, parseInt(sQty, 10) || 1);
    if (!sName.trim()) {
      onNotify('请先扫码或搜索选择器件', 'error');
      return;
    }
    try {
      const created = await createMut.mutateAsync({
        name: sName.trim(),
        category: sCat,
        valueRaw: sVal.trim(),
        pkgRaw: sPkg.trim(),
        qty,
        unitPrice: Math.max(0, parseFloat(sPrice) || 0),
        channel: sLcsc ? '嘉立创' : defaultCh,
        lcscCode: sLcsc.trim(),
        datasheetUrl: sDatasheetUrl.trim(),
        containerId: sLoc || null,
      });
      if (sLcsc.trim()) {
        void api.syncPartLcsc(created.id, sLcsc.trim()).then(() => invalidateAll()).catch(() => {});
      }
      setSessionCount((c) => c + 1);
      onNotify('已入库');
      setSelectedLcsc(null);
      setLcscResults([]);
      setExistingMatch(null);
      setSName('');
      setSVal('');
      setSPkg('');
      setSLcsc('');
      setSDatasheetUrl('');
      if (!keepOpen) onClose();
    } catch (e) {
      onNotify((e as Error).message, 'error');
    }
  };

  const stackExistingStock = async () => {
    if (!existingMatch) return;
    const qty = Math.max(1, parseInt(sQty, 10) || 1);
    await stockMut.mutateAsync({ id: existingMatch.id, delta: qty });
    onNotify(`已叠加 +${qty}（现 ${existingMatch.qty + qty}）`);
    setExistingMatch(null);
    onClose();
  };

  const handleRawChange = (val: string) => {
    setRawText(val);
    if (!val.trim()) return;
    const parsed = parsePartTitle(val);
    setPName(parsed.name);
    setPCat(parsed.category);
    setPVal(parsed.valueRaw);
    setPPkg(parsed.pkgRaw);
    setPQty(String(parsed.qty));
    setPPrice(String(parsed.unitPrice));
    setPChannel(parsed.channel);
    setPLcsc(parsed.lcscCode);
  };

  const submitParsed = async (keepOpen: boolean) => {
    if (!pName.trim()) {
      onNotify('请输入名称', 'error');
      return;
    }
    try {
      const created = await createMut.mutateAsync({
        name: pName.trim(),
        category: pCat,
        valueRaw: pVal.trim(),
        pkgRaw: pPkg.trim(),
        qty: Math.max(0, parseInt(pQty, 10) || 1),
        unitPrice: Math.max(0, parseFloat(pPrice) || 0),
        channel: pChannel,
        lcscCode: pLcsc.trim(),
        containerId: pLoc || null,
      });
      if (pLcsc.trim()) {
        void api.syncPartLcsc(created.id, pLcsc.trim()).then(() => invalidateAll()).catch(() => {});
      }
      setSessionCount((c) => c + 1);
      setRawText('');
      setPName('');
      setPVal('');
      setPPkg('');
      setPLcsc('');
      onNotify('已入库');
      if (keepOpen) {
        parseTextareaRef.current?.focus();
      } else {
        onClose();
      }
    } catch (e) {
      onNotify((e as Error).message, 'error');
    }
  };

  const submitManual = async (keepOpen: boolean) => {
    if (!mName.trim()) {
      onNotify('请输入名称', 'error');
      return;
    }
    try {
      await createMut.mutateAsync({
        name: mName.trim(),
        category: mCat,
        valueRaw: mVal.trim(),
        pkgRaw: mPkg.trim(),
        qty: Math.max(0, parseInt(mQty, 10) || 1),
        channel: mChannel,
        containerId: mLoc || null,
      });
      setSessionCount((c) => c + 1);
      onNotify('已入库');
      if (keepOpen) {
        setMName('');
        setMVal('');
        manualNameRef.current?.focus();
      } else {
        setMName('');
        setMVal('');
        setMPkg('');
        onClose();
      }
    } catch (e) {
      onNotify((e as Error).message, 'error');
    }
  };

  const batchPreview = batchText.trim() ? parseMultiLineTitles(batchText) : [];

  const submitBatch = async () => {
    if (!batchPreview.length) {
      onNotify('请粘贴多行标题', 'error');
      return;
    }
    try {
      const res = await batchMut.mutateAsync(
        batchPreview.map((item) => ({
          name: item.name,
          category: item.category,
          valueRaw: item.valueRaw,
          pkgRaw: item.pkgRaw,
          qty: item.qty,
          unitPrice: item.unitPrice,
          channel: item.channel,
          lcscCode: item.lcscCode,
          containerId: batchLoc || null,
        }))
      );
      setBatchText('');
      onNotify(`已批量入库 ${res.created} 项`);
      onClose();
    } catch (e) {
      onNotify((e as Error).message, 'error');
    }
  };

  const submitSampleBook = async () => {
    if (sbSelected.length === 0) {
      onNotify('请至少勾选一个阻容值', 'error');
      return;
    }
    const qty = Math.max(1, parseInt(sbQty, 10) || 50);
    const unitPrice = Math.max(0, parseFloat(sbPrice) || 0);
    const isRes = sbType === 'res';
    try {
      const res = await batchMut.mutateAsync(
        sbSelected.map((val) => ({
          name: `${sbPkg} ${isRes ? '贴片电阻' : '贴片电容'} ${val}`,
          category: isRes ? '电阻' : '电容',
          valueRaw: val,
          pkgRaw: sbPkg,
          qty,
          unitPrice,
          channel: sbChannel,
          containerId: sbLoc || null,
        }))
      );
      onNotify(`已批量建档 ${res.created} 项`);
      onClose();
    } catch (e) {
      onNotify((e as Error).message, 'error');
    }
  };

  const submitAiBatch = async () => {
    const selected = aiItems.filter((i) => i.checked && i.name.trim());
    if (selected.length === 0) {
      onNotify('请至少勾选一项', 'error');
      return;
    }
    try {
      const res = await batchMut.mutateAsync(
        selected.map((i) => ({
          name: i.name.trim(),
          category: i.category,
          valueRaw: i.valueRaw.trim(),
          pkgRaw: i.pkgRaw.trim(),
          qty: Math.max(1, i.qty || 1),
          unitPrice: Math.max(0, i.unitPrice || 0),
          channel: i.channel,
          lcscCode: i.lcscCode.trim(),
          note: i.note.trim(),
          containerId: aiLoc || null,
        }))
      );
      let lcscMsg = '';
      if (aiAutoLcsc && res.ids.length > 0) {
        setAiBatchSyncing(true);
        try {
          const syncRes = await api.batchSyncLcsc({ ids: res.ids, forceImage: true });
          invalidateAll();
          if (syncRes.matched > 0) {
            lcscMsg = `，已匹配立创 ${syncRes.matched} 项`;
          }
        } catch {
          // non-fatal: parts already created
        } finally {
          setAiBatchSyncing(false);
        }
      }
      setAiItems([]);
      setAiFile(null);
      setAiPreviewUrl('');
      setAiText('');
      onNotify(`已批量入库 ${res.created} 项${lcscMsg}`);
      onClose();
    } catch (e) {
      onNotify((e as Error).message, 'error');
    }
  };

  const inputCls =
    'w-full px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg max-h-[92vh] sm:max-h-[90vh] flex flex-col bg-[var(--card)] border border-[var(--border)] rounded shadow-xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3 border-b border-[var(--border)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-sm">入库</span>
            {sessionCount > 0 && (
              <span className="px-2 py-0.5 rounded text-xs font-mono tint-success">
                已录 {sessionCount}
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded hover-surface text-[var(--muted)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 sm:px-5 pt-2 pb-1 sm:pb-0 flex flex-wrap sm:flex-nowrap items-center gap-x-4 gap-y-1 border-b border-[var(--border)] shrink-0">
          {(
            [
              ['scan', '扫码 / 立创'],
              ['ai', 'AI 识别'],
              ['parse', '粘贴解析'],
              ['manual', '手动录入'],
              ['samplebook', '阻容样本本'],
              ['batch', '多行批量'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`py-1.5 sm:pt-0.5 sm:pb-2 text-xs font-medium border-b-2 whitespace-nowrap transition cursor-pointer ${
                tab === id
                  ? 'border-[var(--primary)] text-[var(--primary)]'
                  : 'border-transparent text-[var(--muted)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="overflow-y-auto flex-1">
          {/* Tab 0: Scan + LCSC Lookup */}
          {tab === 'scan' && (
            <div className="p-5 space-y-3.5">
              <BarcodeScanner
                loading={scanLoading}
                rtspEnabled={Boolean(settings?.rtspEnabled && settings?.rtspUrl)}
                onDecoded={(txt) => void handleScanOrLookup(txt, true)}
                onSearchSubmit={(txt) => void handleScanOrLookup(txt, false)}
              />

              <div className="flex items-center justify-between text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer text-[var(--muted)]">
                  <input
                    type="checkbox"
                    checked={autoAdd}
                    onChange={(e) => setAutoAdd(e.target.checked)}
                    className="accent-[var(--primary)]"
                  />
                  <span>扫码连续自动入库</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="text-[var(--muted)]">默认位置</span>
                  <select
                    value={sLoc}
                    onChange={(e) => setSLoc(e.target.value)}
                    className="px-2 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs"
                  >
                    {containers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Existing part hit banner (stack stock instead of duplicating) */}
              {existingMatch && (
                <div className="px-3 py-2 rounded tint-warning flex items-center justify-between gap-2 text-xs">
                  <span className="truncate">
                    库内已有「{existingMatch.name}」（余 {existingMatch.qty}）
                  </span>
                  <button
                    onClick={stackExistingStock}
                    className="px-2.5 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium shrink-0 cursor-pointer"
                  >
                    叠加 +{sQty || 1}
                  </button>
                </div>
              )}

              {/* LCSC keyword search result picker */}
              {lcscResults.length > 0 && (
                <div className="max-h-44 overflow-y-auto rounded border border-[var(--border)] divide-y divide-[var(--border)]">
                  {lcscResults.map((item) => (
                    <div
                      key={item.lcscCode}
                      onClick={() => {
                        fillFromLcsc(item);
                        setLcscResults([]);
                      }}
                      className="px-3 py-2 hover-surface cursor-pointer flex items-center justify-between gap-2.5 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {item.imageUrl && (
                          <img
                            src={item.imageUrl}
                            alt=""
                            className="w-8 h-8 rounded object-contain bg-white border border-[var(--border)] shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="font-medium truncate">{item.name}</div>
                          <div className="text-[var(--muted)] font-mono truncate">
                            {item.lcscCode} · {item.pkgRaw || '-'} · ¥{item.unitPrice.toFixed(3)}
                          </div>
                        </div>
                      </div>
                      <span className="px-1.5 py-0.5 rounded tint-primary shrink-0">选用</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Selected LCSC preview strip */}
              {selectedLcsc && (
                <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)] flex items-center justify-between gap-2.5 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {selectedLcsc.imageUrl && (
                      <img
                        src={selectedLcsc.imageUrl}
                        alt=""
                        className="w-9 h-9 rounded object-contain bg-white border border-[var(--border)] shrink-0"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="font-mono font-semibold truncate">{selectedLcsc.lcscCode}</div>
                      <div className="text-[var(--muted)] truncate">
                        {selectedLcsc.brand || selectedLcsc.catalogName}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <a
                      href={selectedLcsc.lcscUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[var(--primary)] flex items-center gap-0.5 hover:underline"
                    >
                      商城 <ExternalLink className="w-3 h-3" />
                    </a>
                    {selectedLcsc.datasheetUrl && (
                      <a
                        href={selectedLcsc.datasheetUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[var(--primary)] flex items-center gap-0.5 hover:underline"
                      >
                        PDF <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              )}

              {/* Editable Form */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="col-span-2 sm:col-span-3">
                  <label className="text-[var(--muted)] block mb-1">名称 / 型号</label>
                  <input value={sName} onChange={(e) => setSName(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">分类</label>
                  <select value={sCat} onChange={(e) => setSCat(e.target.value)} className={inputCls}>
                    {PART_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">参数值</label>
                  <input
                    value={sVal}
                    onChange={(e) => setSVal(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">封装</label>
                  <input
                    value={sPkg}
                    onChange={(e) => setSPkg(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">数量</label>
                  <input
                    type="number"
                    min={1}
                    value={sQty}
                    onChange={(e) => setSQty(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">单价 (¥)</label>
                  <input
                    type="number"
                    step="0.001"
                    min={0}
                    value={sPrice}
                    onChange={(e) => setSPrice(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">立创编号</label>
                  <input
                    value={sLcsc}
                    onChange={(e) => setSLcsc(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded border border-[var(--border)] text-xs cursor-pointer hover-surface"
                >
                  取消
                </button>
                <button
                  disabled={createMut.isPending || !sName.trim()}
                  onClick={() => void submitScanned(true)}
                  className="px-4 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer hover:opacity-90 disabled:opacity-50"
                >
                  入库并继续
                </button>
              </div>
            </div>
          )}

          {/* Tab: AI Screenshot / Text Order Parser */}
          {tab === 'ai' && (
            <div className="p-5 space-y-3.5 text-xs">
              {!settings?.aiEnabled ? (
                <div className="p-6 rounded border border-dashed border-[var(--border)] text-center space-y-2">
                  <div className="text-[var(--muted)]">未启用 AI 模型</div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSettings?.();
                    }}
                    className="text-[var(--primary)] hover:underline font-medium cursor-pointer"
                  >
                    去「设置」配置 API →
                  </button>
                </div>
              ) : (
                <>
                  {/* Local Camera & RTSP Screenshot Capture */}
                  <CameraCapture
                    rtspEnabled={Boolean(settings?.rtspEnabled && settings?.rtspUrl)}
                    disabled={aiParseMut.isPending}
                    onCapture={(file, autoAnalyze) => {
                      setAiFile(file);
                      setAiPreviewUrl((prev) => {
                        if (prev) URL.revokeObjectURL(prev);
                        return URL.createObjectURL(file);
                      });
                      if (autoAnalyze) {
                        aiParseMut.mutate({ file, text: aiText });
                      }
                    }}
                  />

                  {/* Image drop/paste zone */}
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <div
                      onClick={() => aiFileRef.current?.click()}
                      className="flex-1 p-3 rounded border border-dashed border-[var(--border)] hover:border-[var(--primary)] bg-[var(--bg)] cursor-pointer flex items-center justify-center gap-2 min-h-[76px]"
                    >
                      {aiPreviewUrl ? (
                        <div className="flex items-center gap-2.5 w-full">
                          <img
                            src={aiPreviewUrl}
                            alt=""
                            className="w-14 h-14 object-contain rounded border border-[var(--border)] bg-white shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{aiFile?.name || '已粘贴截图'}</div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setAiFile(null);
                                setAiPreviewUrl('');
                              }}
                              className="text-[var(--error)] hover:underline mt-0.5 cursor-pointer"
                            >
                              移除图片
                            </button>
                          </div>
                        </div>
                      ) : (
                        <span className="text-[var(--muted)] flex items-center gap-1.5">
                          <ImageUp className="w-4 h-4" />
                          <span>点此选图或直接 Ctrl+V 粘贴订单截图</span>
                        </span>
                      )}
                    </div>
                    <input
                      ref={aiFileRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) {
                          setAiFile(f);
                          setAiPreviewUrl((prev) => {
                            if (prev) URL.revokeObjectURL(prev);
                            return URL.createObjectURL(f);
                          });
                        }
                        e.target.value = '';
                      }}
                    />
                  </div>

                  <textarea
                    rows={2}
                    value={aiText}
                    onChange={(e) => setAiText(e.target.value)}
                    placeholder="可选：补充订单文字或直接粘贴整段杂乱订单…"
                    className="w-full p-2.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs"
                  />

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[var(--muted)]">入库位置</span>
                      <select
                        value={aiLoc}
                        onChange={(e) => setAiLoc(e.target.value)}
                        className="px-2 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs"
                      >
                        {containers.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      disabled={aiParseMut.isPending || (!aiFile && !aiText.trim())}
                      onClick={() => aiParseMut.mutate(undefined)}
                      className="px-3.5 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{aiParseMut.isPending ? '识别中…' : 'AI 识别'}</span>
                    </button>
                  </div>

                  {/* Editable AI results */}
                  {aiItems.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[var(--muted)]">已识别 {aiItems.length} 项</span>
                        <button
                          type="button"
                          onClick={() => setAiItems([])}
                          className="text-[var(--muted)] hover:text-[var(--error)] hover:underline cursor-pointer"
                        >
                          清空列表
                        </button>
                      </div>
                      <div className="max-h-56 overflow-y-auto rounded border border-[var(--border)] divide-y divide-[var(--border)]">
                        {aiItems.map((item, idx) => (
                          <div key={idx} className="p-2.5 space-y-1.5 bg-[var(--bg)]">
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={item.checked}
                                onChange={() =>
                                  setAiItems((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, checked: !x.checked } : x
                                    )
                                  )
                                }
                                className="accent-[var(--primary)]"
                              />
                              <input
                                value={item.name}
                                onChange={(e) =>
                                  setAiItems((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, name: e.target.value } : x
                                    )
                                  )
                                }
                                className="flex-1 px-2 py-1 rounded bg-[var(--card)] border border-[var(--border)] font-medium"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setAiItems((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="text-[var(--muted)] hover:text-[var(--error)] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className="grid grid-cols-5 gap-1.5 pl-5 font-mono">
                              <select
                                value={item.category}
                                onChange={(e) =>
                                  setAiItems((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, category: e.target.value as any } : x
                                    )
                                  )
                                }
                                className="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)]"
                              >
                                {PART_CATEGORIES.map((c) => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                              <input
                                value={item.valueRaw}
                                placeholder="参数"
                                onChange={(e) =>
                                  setAiItems((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, valueRaw: e.target.value } : x
                                    )
                                  )
                                }
                                className="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)]"
                              />
                              <input
                                value={item.pkgRaw}
                                placeholder="封装"
                                onChange={(e) =>
                                  setAiItems((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, pkgRaw: e.target.value } : x
                                    )
                                  )
                                }
                                className="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)]"
                              />
                              <input
                                type="number"
                                min={1}
                                value={item.qty}
                                onChange={(e) =>
                                  setAiItems((prev) =>
                                    prev.map((x, i) =>
                                      i === idx
                                        ? { ...x, qty: Math.max(1, parseInt(e.target.value, 10) || 1) }
                                        : x
                                    )
                                  )
                                }
                                className="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)]"
                              />
                              <input
                                type="number"
                                step="0.01"
                                min={0}
                                value={item.unitPrice}
                                onChange={(e) =>
                                  setAiItems((prev) =>
                                    prev.map((x, i) =>
                                      i === idx
                                        ? { ...x, unitPrice: Math.max(0, parseFloat(e.target.value) || 0) }
                                        : x
                                    )
                                  )
                                }
                                className="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)]"
                              />
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-1.5 text-[var(--muted)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={aiAutoLcsc}
                            onChange={(e) => setAiAutoLcsc(e.target.checked)}
                            className="accent-[var(--primary)]"
                          />
                          <span>自动匹配立创图片与文档</span>
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={onClose}
                            className="px-3.5 py-1.5 rounded border border-[var(--border)] cursor-pointer hover-surface"
                          >
                            取消
                          </button>
                          <button
                            disabled={
                              batchMut.isPending ||
                              aiBatchSyncing ||
                              aiItems.filter((i) => i.checked).length === 0
                            }
                            onClick={() => void submitAiBatch()}
                            className="px-4 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer disabled:opacity-40"
                          >
                            {aiBatchSyncing
                              ? '匹配立创中…'
                              : `批量入库 (${aiItems.filter((i) => i.checked).length} 项)`}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Tab 1: Paste Parse */}
          {tab === 'parse' && (
            <div className="p-5 space-y-3.5">
              <textarea
                ref={parseTextareaRef}
                rows={2}
                value={rawText}
                onChange={(e) => handleRawChange(e.target.value)}
                placeholder="粘贴拼多多 / 淘宝 / 立创商品标题…"
                className="w-full p-2.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs"
              />

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="col-span-2 sm:col-span-3">
                  <label className="text-[var(--muted)] block mb-1">名称 / 型号</label>
                  <input value={pName} onChange={(e) => setPName(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">分类</label>
                  <select value={pCat} onChange={(e) => setPCat(e.target.value)} className={inputCls}>
                    {PART_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">参数值</label>
                  <input
                    value={pVal}
                    onChange={(e) => setPVal(e.target.value)}
                    placeholder="10kΩ / 0.1uF"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">封装</label>
                  <input
                    value={pPkg}
                    onChange={(e) => setPPkg(e.target.value)}
                    placeholder="0603"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">数量</label>
                  <input
                    type="number"
                    min={0}
                    value={pQty}
                    onChange={(e) => setPQty(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">单价 (¥)</label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    value={pPrice}
                    onChange={(e) => setPPrice(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">渠道</label>
                  <select
                    value={pChannel}
                    onChange={(e) => setPChannel(e.target.value)}
                    className={inputCls}
                  >
                    {PURCHASE_CHANNELS.map((ch) => (
                      <option key={ch} value={ch}>
                        {ch}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">立创编号</label>
                  <input
                    value={pLcsc}
                    onChange={(e) => setPLcsc(e.target.value)}
                    placeholder="选填 Cxxxx"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div className="col-span-2">
                  <label className="text-[var(--muted)] block mb-1">位置</label>
                  <select value={pLoc} onChange={(e) => setPLoc(e.target.value)} className={inputCls}>
                    {containers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded border border-[var(--border)] text-xs cursor-pointer hover-surface"
                >
                  取消
                </button>
                <button
                  disabled={createMut.isPending || !pName.trim()}
                  onClick={() => void submitParsed(true)}
                  className="px-4 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer hover:opacity-90 disabled:opacity-50"
                >
                  入库并继续
                </button>
              </div>
            </div>
          )}

          {/* Tab 2: Manual */}
          {tab === 'manual' && (
            <div className="p-5 space-y-3.5">
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="col-span-2">
                  <label className="text-[var(--muted)] block mb-1">名称 / 型号</label>
                  <input
                    ref={manualNameRef}
                    value={mName}
                    onChange={(e) => setMName(e.target.value)}
                    placeholder="ESP32-C3 SuperMini"
                    className={inputCls}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') submitManual(true);
                    }}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">数量</label>
                  <input
                    type="number"
                    min={0}
                    value={mQty}
                    onChange={(e) => setMQty(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">参数值</label>
                  <input
                    value={mVal}
                    onChange={(e) => setMVal(e.target.value)}
                    placeholder="10kΩ / 3.3V"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">封装</label>
                  <input
                    value={mPkg}
                    onChange={(e) => setMPkg(e.target.value)}
                    placeholder="0603 / 模块"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">分类</label>
                  <select value={mCat} onChange={(e) => setMCat(e.target.value)} className={inputCls}>
                    {PART_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">渠道</label>
                  <select
                    value={mChannel}
                    onChange={(e) => setMChannel(e.target.value)}
                    className={inputCls}
                  >
                    {PURCHASE_CHANNELS.map((ch) => (
                      <option key={ch} value={ch}>
                        {ch}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">位置</label>
                  <select value={mLoc} onChange={(e) => setMLoc(e.target.value)} className={inputCls}>
                    {containers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded border border-[var(--border)] text-xs cursor-pointer hover-surface"
                >
                  取消
                </button>
                <button
                  disabled={createMut.isPending || !mName.trim()}
                  onClick={() => void submitManual(true)}
                  className="px-4 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer hover:opacity-90 disabled:opacity-50"
                >
                  入库并继续
                </button>
              </div>
            </div>
          )}

          {/* Tab: Sample Book (E24 SMD Resistors / MLCC Capacitors) */}
          {tab === 'samplebook' && (
            <div className="p-5 space-y-3.5 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <label className="text-[var(--muted)] block mb-1">类型</label>
                  <select
                    value={sbType}
                    onChange={(e) => {
                      const next = e.target.value as 'res' | 'cap';
                      setSbType(next);
                      setSbSelected(next === 'res' ? POPULAR_RESISTORS : POPULAR_CAPACITORS);
                    }}
                    className={inputCls}
                  >
                    <option value="res">贴片电阻</option>
                    <option value="cap">贴片电容</option>
                  </select>
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">封装</label>
                  <select
                    value={sbPkg}
                    onChange={(e) => setSbPkg(e.target.value as '0402' | '0603' | '0805' | '1206')}
                    className={`${inputCls} font-mono`}
                  >
                    <option value="0402">0402</option>
                    <option value="0603">0603</option>
                    <option value="0805">0805</option>
                    <option value="1206">1206</option>
                  </select>
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">每值数量</label>
                  <input
                    type="number"
                    min={1}
                    value={sbQty}
                    onChange={(e) => setSbQty(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="text-[var(--muted)] block mb-1">单价 (¥)</label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    value={sbPrice}
                    onChange={(e) => setSbPrice(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div className="col-span-1 sm:col-span-2">
                  <label className="text-[var(--muted)] block mb-1">渠道</label>
                  <select
                    value={sbChannel}
                    onChange={(e) => setSbChannel(e.target.value)}
                    className={inputCls}
                  >
                    {PURCHASE_CHANNELS.map((ch) => (
                      <option key={ch} value={ch}>
                        {ch}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-1 sm:col-span-2">
                  <label className="text-[var(--muted)] block mb-1">存放位置</label>
                  <select value={sbLoc} onChange={(e) => setSbLoc(e.target.value)} className={inputCls}>
                    {containers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">
                    勾选规格（已选 <strong className="font-mono text-[var(--fg)]">{sbSelected.length}</strong>）
                  </span>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        setSbSelected(sbType === 'res' ? POPULAR_RESISTORS : POPULAR_CAPACITORS)
                      }
                      className="text-[var(--primary)] hover:underline cursor-pointer"
                    >
                      常用精选
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSbSelected(sbType === 'res' ? COMMON_RESISTORS : COMMON_CAPACITORS)
                      }
                      className="text-[var(--primary)] hover:underline cursor-pointer"
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      onClick={() => setSbSelected([])}
                      className="text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                    >
                      清空
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
                  {(sbType === 'res' ? COMMON_RESISTORS : COMMON_CAPACITORS).map((val) => {
                    const active = sbSelected.includes(val);
                    return (
                      <button
                        type="button"
                        key={val}
                        onClick={() =>
                          setSbSelected((prev) =>
                            prev.includes(val) ? prev.filter((x) => x !== val) : [...prev, val]
                          )
                        }
                        className={`py-1.5 px-1 rounded border font-mono text-xs cursor-pointer transition ${
                          active
                            ? 'border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-fg)]'
                            : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)]'
                        }`}
                      >
                        {val}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded border border-[var(--border)] text-xs cursor-pointer hover-surface"
                >
                  取消
                </button>
                <button
                  disabled={batchMut.isPending || sbSelected.length === 0}
                  onClick={() => void submitSampleBook()}
                  className="px-4 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer hover:opacity-90 disabled:opacity-50"
                >
                  批量建档 ({sbSelected.length} 项)
                </button>
              </div>
            </div>
          )}

          {/* Tab 3: Batch */}
          {tab === 'batch' && (
            <div className="p-5 space-y-3.5">
              <textarea
                rows={5}
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                placeholder={'每行一条商品标题，例如：\n0603 10k 贴片电阻 100个 拼多多 ¥1.5\n0603 0.1uF 104 电容 100个 拼多多 ¥2.0'}
                className="w-full p-2.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs font-mono"
              />

              <div className="flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-[var(--muted)]">位置</span>
                  <select
                    value={batchLoc}
                    onChange={(e) => setBatchLoc(e.target.value)}
                    className="px-2.5 py-1 rounded bg-[var(--bg)] border border-[var(--border)]"
                  >
                    {containers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <span className="font-mono text-[var(--muted)]">已识别 {batchPreview.length} 条</span>
              </div>

              {batchPreview.length > 0 && (
                <div className="max-h-36 overflow-y-auto rounded border border-[var(--border)] divide-y divide-[var(--border)] text-xs">
                  {batchPreview.map((item, idx) => (
                    <div key={idx} className="px-3 py-1.5 flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{item.name}</span>
                      <span className="font-mono text-[var(--muted)] shrink-0">
                        {item.pkgRaw || '-'} · ×{item.qty}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded border border-[var(--border)] text-xs cursor-pointer hover-surface"
                >
                  取消
                </button>
                <button
                  disabled={batchMut.isPending || batchPreview.length === 0}
                  onClick={submitBatch}
                  className="px-4 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer hover:opacity-90 disabled:opacity-50"
                >
                  批量入库 ({batchPreview.length})
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
