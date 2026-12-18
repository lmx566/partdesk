import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, FileText, ImagePlus, Plus, Printer, RefreshCw, Search, Trash2, X } from 'lucide-react';
import {
  PART_CATEGORIES,
  PURCHASE_CHANNELS,
  type ContainerDTO,
  type LcscProductDTO,
  type PartDTO,
  type PinoutItem,
} from '@partdesk/shared';
import { api } from '../api/client';

interface PartDetailDrawerProps {
  partId: string | null;
  containers: ContainerDTO[];
  onClose: () => void;
  onJumpStorage: (containerId: string | null, slotCode: string) => void;
  onPrintLabel: (part: PartDTO) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export function PartDetailDrawer({
  partId,
  containers,
  onClose,
  onJumpStorage,
  onPrintLabel,
  onNotify,
}: PartDetailDrawerProps) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploadKind, setUploadKind] = useState<'photo' | 'pinout' | 'datasheet'>('pinout');
  const [editing, setEditing] = useState(false);

  // Editable draft fields
  const [note, setNote] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('其他');
  const [valueRaw, setValueRaw] = useState('');
  const [pkgRaw, setPkgRaw] = useState('');
  const [minQty, setMinQty] = useState('5');
  const [unitPrice, setUnitPrice] = useState('0');
  const [channel, setChannel] = useState('拼多多');
  const [lcscCode, setLcscCode] = useState('');
  const [datasheetUrl, setDatasheetUrl] = useState('');
  const [containerId, setContainerId] = useState('');
  const [slotCode, setSlotCode] = useState('');
  const [pinout, setPinout] = useState<PinoutItem[]>([]);
  const [newPin, setNewPin] = useState({ pin: '', name: '', desc: '' });

  // LCSC match picker state
  const [lcscPickerOpen, setLcscPickerOpen] = useState(false);
  const [lcscQuery, setLcscQuery] = useState('');
  const [lcscResults, setLcscResults] = useState<LcscProductDTO[]>([]);
  const [lcscSearching, setLcscSearching] = useState(false);
  const [lcscSyncName, setLcscSyncName] = useState(true);
  const [lcscSyncImage, setLcscSyncImage] = useState(true);
  const [lcscSyncPdf, setLcscSyncPdf] = useState(true);

  const { data: part, isLoading } = useQuery({
    queryKey: ['part', partId],
    queryFn: () => api.getPart(partId!),
    enabled: Boolean(partId),
  });

  useEffect(() => {
    if (!part) return;
    setNote(part.note);
    setName(part.name);
    setCategory(part.category);
    setValueRaw(part.valueRaw);
    setPkgRaw(part.pkgRaw);
    setMinQty(String(part.minQty));
    setUnitPrice(String(part.unitPrice));
    setChannel(part.channel);
    setLcscCode(part.lcscCode);
    setDatasheetUrl(part.datasheetUrl || '');
    setContainerId(part.containerId || '');
    setSlotCode(part.slotCode);
    setPinout(part.pinout || []);
    setEditing(false);
    setLcscPickerOpen(false);
    setLcscResults([]);
  }, [part]);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['parts'] });
    qc.invalidateQueries({ queryKey: ['part', partId] });
    qc.invalidateQueries({ queryKey: ['containers'] });
    qc.invalidateQueries({ queryKey: ['stats'] });
    qc.invalidateQueries({ queryKey: ['restock'] });
  };

  const stockMut = useMutation({
    mutationFn: (delta: number) => api.adjustStock(partId!, { delta }),
    onSuccess: () => invalidateAll(),
  });

  const updateMut = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.updatePart(partId!, payload),
    onSuccess: () => invalidateAll(),
  });

  const deleteMut = useMutation({
    mutationFn: () => api.deletePart(partId!),
    onSuccess: () => {
      invalidateAll();
      onNotify('已删除');
      onClose();
    },
  });

  const uploadMut = useMutation({
    mutationFn: ({ file, kind }: { file: File; kind: 'photo' | 'pinout' | 'datasheet' }) =>
      api.uploadAttachment(partId!, file, kind),
    onSuccess: () => {
      invalidateAll();
      onNotify('附件已上传');
    },
  });

  const delAttMut = useMutation({
    mutationFn: (attId: string) => api.deleteAttachment(partId!, attId),
    onSuccess: () => invalidateAll(),
  });

  const syncLcscMut = useMutation({
    mutationFn: (opts?: {
      lcscCode?: string;
      updateName?: boolean;
      forceImage?: boolean;
      forceDatasheet?: boolean;
      replaceImage?: boolean;
    }) => api.syncPartLcsc(partId!, opts ?? { lcscCode: part?.lcscCode }),
    onSuccess: (res) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ['settings'] });
      setLcscPickerOpen(false);
      const bits = [`已匹配 ${res.lcsc.lcscCode}`];
      if (res.downloadedImage) bits.push('图片已缓存');
      if (res.downloadedDatasheet) bits.push('规格书已缓存');
      onNotify(bits.join(' · '));
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const runLcscSearch = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setLcscSearching(true);
    try {
      const res = await api.searchLcsc(trimmed, 8);
      setLcscResults(res.items);
      if (res.items.length === 0) onNotify('立创未查到相关器件', 'error');
    } catch (e) {
      onNotify((e as Error).message, 'error');
    } finally {
      setLcscSearching(false);
    }
  };

  const openLcscPicker = () => {
    if (!part) return;
    const isPassive =
      part.category === '电阻' || part.category === '电容' || part.category === '电感';
    const defaultQ = part.lcscCode
      ? part.lcscCode
      : isPassive && part.valueRaw
        ? `${part.pkgRaw ? `${part.pkgRaw} ` : ''}${part.valueRaw} ${part.category}`
        : `${part.name}${part.pkgRaw && !part.name.toLowerCase().includes(part.pkgRaw.toLowerCase()) ? ` ${part.pkgRaw}` : ''}`;
    setLcscQuery(defaultQ.trim());
    setLcscPickerOpen(true);
    void runLcscSearch(defaultQ.trim());
  };

  const cachePdfMut = useMutation({
    mutationFn: () => api.cachePartDatasheet(partId!),
    onSuccess: () => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ['settings'] });
      onNotify('规格书 PDF 已缓存到本地');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  // Keyboard: Esc to close, Ctrl/Cmd+V to paste image directly as pinout/photo
  useEffect(() => {
    if (!partId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            uploadMut.mutate({ file, kind: 'pinout' });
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
  }, [partId, onClose]);

  if (!partId) return null;

  const saveEdit = async () => {
    await updateMut.mutateAsync({
      name: name.trim(),
      category,
      valueRaw: valueRaw.trim(),
      pkgRaw: pkgRaw.trim(),
      minQty: Math.max(0, parseInt(minQty, 10) || 0),
      unitPrice: Math.max(0, parseFloat(unitPrice) || 0),
      channel,
      lcscCode: lcscCode.trim(),
      datasheetUrl: datasheetUrl.trim(),
      containerId: containerId || null,
      slotCode: slotCode.trim(),
    });
    setEditing(false);
    onNotify('已保存');
  };

  const addPinRow = async () => {
    if (!newPin.pin.trim() || !newPin.name.trim()) return;
    const next = [...pinout, { pin: newPin.pin.trim(), name: newPin.name.trim(), desc: newPin.desc.trim() }];
    setPinout(next);
    setNewPin({ pin: '', name: '', desc: '' });
    await updateMut.mutateAsync({ pinout: next });
  };

  const removePinRow = async (idx: number) => {
    const next = pinout.filter((_, i) => i !== idx);
    setPinout(next);
    await updateMut.mutateAsync({ pinout: next });
  };

  const inputCls =
    'w-full px-2 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs';

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-[var(--card)] border-l border-[var(--border)] h-full overflow-y-auto p-5 flex flex-col gap-4 shadow-2xl">
        {isLoading || !part ? (
          <div className="text-xs text-[var(--muted)] py-10 text-center">加载中…</div>
        ) : (
          <>
            {/* Header */}
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[var(--border)]">
              <div className="min-w-0">
                <div className="text-xs text-[var(--muted)] font-mono">
                  {part.category}{part.pkgRaw ? ` · ${part.pkgRaw}` : ''}
                </div>
                <h2 className="text-base font-semibold mt-0.5 break-words">{part.name}</h2>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => setEditing(!editing)}
                  className="px-2.5 py-1.5 rounded border border-[var(--border)] text-xs hover-surface cursor-pointer"
                >
                  {editing ? '取消' : '编辑'}
                </button>
                <button
                  onClick={onClose}
                  className="p-1.5 rounded hover-surface text-[var(--muted)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Stock Block */}
            <div className="p-3 rounded bg-[var(--bg)] border border-[var(--border)] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-[var(--muted)]">库存（预警 {part.minQty}）</span>
                <span
                  className={`text-xl font-mono font-bold tabular-nums ${
                    part.qty <= part.minQty ? 'text-[var(--error)]' : ''
                  }`}
                >
                  {part.qty}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5 text-xs font-mono">
                {[-10, -1, 1, 10].map((d) => (
                  <button
                    key={d}
                    onClick={() => stockMut.mutate(d)}
                    className="py-1.5 rounded border border-[var(--border)] bg-[var(--card)] hover-surface cursor-pointer"
                  >
                    {d > 0 ? `+${d}` : d}
                  </button>
                ))}
              </div>
            </div>

            {/* Core Fields or Inline Edit Form */}
            {editing ? (
              <div className="p-3.5 rounded bg-[var(--bg)] border border-[var(--border)] space-y-2.5 text-xs">
                <div>
                  <label className="text-[var(--muted)] block mb-1">名称</label>
                  <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[var(--muted)] block mb-1">分类</label>
                    <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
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
                      value={valueRaw}
                      onChange={(e) => setValueRaw(e.target.value)}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="text-[var(--muted)] block mb-1">封装</label>
                    <input
                      value={pkgRaw}
                      onChange={(e) => setPkgRaw(e.target.value)}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="text-[var(--muted)] block mb-1">预警线</label>
                    <input
                      type="number"
                      value={minQty}
                      onChange={(e) => setMinQty(e.target.value)}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="text-[var(--muted)] block mb-1">渠道</label>
                    <select value={channel} onChange={(e) => setChannel(e.target.value)} className={inputCls}>
                      {PURCHASE_CHANNELS.map((ch) => (
                        <option key={ch} value={ch}>
                          {ch}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[var(--muted)] block mb-1">单价 (¥)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={unitPrice}
                      onChange={(e) => setUnitPrice(e.target.value)}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="text-[var(--muted)] block mb-1">立创编号</label>
                    <input
                      value={lcscCode}
                      onChange={(e) => setLcscCode(e.target.value)}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="text-[var(--muted)] block mb-1">容器</label>
                    <select
                      value={containerId}
                      onChange={(e) => setContainerId(e.target.value)}
                      className={inputCls}
                    >
                      <option value="">未分配</option>
                      {containers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-2">
                    <label className="text-[var(--muted)] block mb-1">格位（网格盒如 A1）</label>
                    <input
                      value={slotCode}
                      onChange={(e) => setSlotCode(e.target.value)}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-[var(--muted)] block mb-1">规格书链接</label>
                    <input
                      value={datasheetUrl}
                      onChange={(e) => setDatasheetUrl(e.target.value)}
                      placeholder="https://..."
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                </div>
                <button
                  onClick={saveEdit}
                  className="w-full py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
                >
                  保存修改
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[var(--muted)]">位置</div>
                  <div className="font-medium mt-0.5">
                    {part.slotCode ? `${part.containerName} · ${part.slotCode}` : part.containerName}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[var(--muted)]">参数</div>
                  <div className="font-mono font-medium mt-0.5">{part.valueRaw || '—'}</div>
                </div>
                <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[var(--muted)]">渠道</div>
                  <div className="font-medium mt-0.5">
                    {part.channel} · <span className="font-mono">¥{part.unitPrice.toFixed(2)}</span>
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)]">
                  <div className="flex items-center justify-between gap-1 text-[var(--muted)]">
                    <span>立创编号</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => (lcscPickerOpen ? setLcscPickerOpen(false) : openLcscPicker())}
                        className="text-[var(--primary)] hover:underline cursor-pointer"
                      >
                        {lcscPickerOpen ? '收起' : part.lcscCode ? '重选' : '匹配立创'}
                      </button>
                      {part.lcscCode && (
                        <button
                          disabled={syncLcscMut.isPending}
                          onClick={() => syncLcscMut.mutate({ lcscCode: part.lcscCode })}
                          className="text-[var(--primary)] hover:underline flex items-center gap-0.5 cursor-pointer disabled:opacity-50"
                          title="同步立创参数"
                        >
                          <RefreshCw className={`w-3 h-3 ${syncLcscMut.isPending ? 'animate-spin' : ''}`} />
                          同步
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="font-mono font-medium mt-0.5 flex items-center gap-1.5">
                    {part.lcscCode ? (
                      <a
                        href={`https://so.szlcsc.com/global.html?k=${encodeURIComponent(part.lcscCode)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[var(--primary)] hover:underline inline-flex items-center gap-1"
                      >
                        {part.lcscCode}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      '—'
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Inline LCSC Matcher Panel */}
            {lcscPickerOpen && (
              <div className="p-3 rounded bg-[var(--bg)] border border-[var(--primary)] space-y-2.5 text-xs">
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
                    <input
                      value={lcscQuery}
                      onChange={(e) => setLcscQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void runLcscSearch(lcscQuery);
                        }
                      }}
                      placeholder="搜立创型号、参数、封装或 C 编号…"
                      className="w-full pl-8 pr-2.5 py-1.5 rounded bg-[var(--card)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] font-mono"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={lcscSearching || !lcscQuery.trim()}
                    onClick={() => void runLcscSearch(lcscQuery)}
                    className="px-2.5 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer disabled:opacity-40 shrink-0"
                  >
                    {lcscSearching ? '查询中' : '搜索'}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[var(--muted)]">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={lcscSyncName}
                      onChange={(e) => setLcscSyncName(e.target.checked)}
                      className="accent-[var(--primary)]"
                    />
                    <span>同步名称</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={lcscSyncImage}
                      onChange={(e) => setLcscSyncImage(e.target.checked)}
                      className="accent-[var(--primary)]"
                    />
                    <span>拉取实物图</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={lcscSyncPdf}
                      onChange={(e) => setLcscSyncPdf(e.target.checked)}
                      className="accent-[var(--primary)]"
                    />
                    <span>拉取规格书</span>
                  </label>
                </div>

                {lcscSearching ? (
                  <div className="py-4 text-center text-[var(--muted)]">正在查询立创商城…</div>
                ) : lcscResults.length === 0 ? (
                  <div className="py-3 text-center text-[var(--muted)]">暂无结果，可简化关键词重试</div>
                ) : (
                  <div className="max-h-56 overflow-y-auto rounded border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)]">
                    {lcscResults.map((item) => (
                      <button
                        key={item.lcscCode}
                        type="button"
                        disabled={syncLcscMut.isPending}
                        onClick={() =>
                          syncLcscMut.mutate({
                            lcscCode: item.lcscCode,
                            updateName: lcscSyncName,
                            forceImage: lcscSyncImage,
                            forceDatasheet: lcscSyncPdf,
                            replaceImage: lcscSyncImage,
                          })
                        }
                        className="w-full p-2 text-left hover-surface flex items-center gap-2.5 cursor-pointer disabled:opacity-50"
                      >
                        {item.imageUrl ? (
                          <img
                            src={item.imageUrl}
                            alt=""
                            className="w-9 h-9 rounded object-contain bg-white border border-[var(--border)] shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded bg-[var(--bg)] border border-[var(--border)] shrink-0" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-[var(--fg)] truncate">{item.name}</div>
                          <div className="font-mono text-[var(--muted)] truncate mt-0.5">
                            {item.lcscCode}
                            {item.pkgRaw ? ` · ${item.pkgRaw}` : ''}
                            {item.datasheetUrl ? ' · 含PDF' : ''}
                          </div>
                        </div>
                        <span className="text-[var(--primary)] shrink-0 font-medium">选用</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Dedicated Datasheet Card */}
            {(() => {
              const localPdfs = (part.attachments || []).filter(
                (a) => a.kind === 'datasheet' || a.mimeType === 'application/pdf'
              );
              const hasOnline = Boolean(part.datasheetUrl);
              return (
                <div className="p-3 rounded bg-[var(--bg)] border border-[var(--border)] space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">规格书</span>
                    <div className="flex items-center gap-2">
                      {hasOnline && (
                        <a
                          href={part.datasheetUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[var(--primary)] hover:underline inline-flex items-center gap-0.5"
                        >
                          在线查看 <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {hasOnline && localPdfs.length === 0 && (
                        <button
                          disabled={cachePdfMut.isPending}
                          onClick={() => cachePdfMut.mutate()}
                          className="px-2.5 py-1 rounded tint-primary cursor-pointer disabled:opacity-50"
                        >
                          {cachePdfMut.isPending ? '下载中…' : '缓存到本地'}
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setUploadKind('datasheet');
                          fileRef.current?.click();
                        }}
                        className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--card)] hover-surface cursor-pointer"
                      >
                        上传 PDF
                      </button>
                    </div>
                  </div>
                  {!hasOnline && localPdfs.length === 0 && (
                    <div className="text-[var(--muted)]">暂无</div>
                  )}
                  {localPdfs.map((pdf) => (
                    <div
                      key={pdf.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[var(--card)] border border-[var(--border)]"
                    >
                      <a
                        href={pdf.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1.5 text-[var(--primary)] truncate"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{pdf.filename}</span>
                        <span className="px-1.5 py-0.2 rounded tint-success shrink-0">本地</span>
                      </a>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <a
                          href={pdf.url}
                          download={pdf.filename}
                          className="text-[var(--muted)] hover:text-[var(--fg)]"
                          title="下载 PDF"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                        <button
                          onClick={() => delAttMut.mutate(pdf.id)}
                          className="text-[var(--muted)] hover:text-[var(--error)] cursor-pointer"
                          title="删除本地缓存"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}

            {/* Pinout Table */}
            <div className="p-3 rounded bg-[var(--bg)] border border-[var(--border)] space-y-2">
              <div className="text-xs font-medium">引脚</div>
              {pinout.length > 0 && (
                <div className="space-y-1.5">
                  {pinout.map((pin, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[var(--card)] border border-[var(--border)] text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="px-1.5 py-0.5 rounded font-mono tint-primary">{pin.pin}</span>
                        <span className="font-mono font-semibold">{pin.name}</span>
                        {pin.desc && <span className="text-[var(--muted)] truncate">{pin.desc}</span>}
                      </div>
                      <button
                        onClick={() => removePinRow(idx)}
                        className="text-[var(--muted)] hover:text-[var(--error)] cursor-pointer shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-12 gap-1.5 text-xs">
                <input
                  value={newPin.pin}
                  onChange={(e) => setNewPin({ ...newPin, pin: e.target.value })}
                  placeholder="脚位"
                  className="col-span-3 px-2 py-1.5 rounded bg-[var(--card)] border border-[var(--border)] font-mono"
                />
                <input
                  value={newPin.name}
                  onChange={(e) => setNewPin({ ...newPin, name: e.target.value })}
                  placeholder="信号"
                  className="col-span-3 sm:col-span-4 px-2 py-1.5 rounded bg-[var(--card)] border border-[var(--border)] font-mono"
                />
                <input
                  value={newPin.desc}
                  onChange={(e) => setNewPin({ ...newPin, desc: e.target.value })}
                  placeholder="说明"
                  className="col-span-4 px-2 py-1.5 rounded bg-[var(--card)] border border-[var(--border)]"
                />
                <button
                  onClick={addPinRow}
                  className="col-span-2 sm:col-span-1 py-1.5 flex items-center justify-center rounded tint-primary cursor-pointer"
                  title="添加引脚"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Images / Pinout Screenshots */}
            <div className="p-3 rounded bg-[var(--bg)] border border-[var(--border)] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium">图片 / 引脚图</span>
                <button
                  onClick={() => {
                    setUploadKind('pinout');
                    fileRef.current?.click();
                  }}
                  className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--card)] text-xs flex items-center gap-1 hover-surface cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  上传图片
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      const k = f.type === 'application/pdf' ? 'datasheet' : uploadKind;
                      uploadMut.mutate({ file: f, kind: k });
                    }
                    e.target.value = '';
                  }}
                />
              </div>

              {(() => {
                const imgs = (part.attachments || []).filter(
                  (a) => a.kind !== 'datasheet' && a.mimeType !== 'application/pdf'
                );
                if (!imgs.length) return null;
                return (
                  <div className="space-y-2">
                    {imgs.map((att) => (
                      <div key={att.id} className="relative group rounded overflow-hidden border border-[var(--border)]">
                        <a href={att.url} target="_blank" rel="noreferrer">
                          <img src={att.url} alt={att.filename} className="w-full max-h-48 object-contain bg-[var(--card)]" />
                        </a>
                        <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
                          <a
                            href={att.url}
                            download={att.filename}
                            className="p-1 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--fg)] opacity-85 hover:opacity-100"
                            title="下载图片"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </a>
                          <button
                            onClick={() => delAttMut.mutate(att.id)}
                            className="p-1 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--error)] opacity-85 hover:opacity-100 cursor-pointer"
                            title="删除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>

            {/* Notes */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium block">备注</label>
              <textarea
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onBlur={() => {
                  if (note !== part.note) updateMut.mutate({ note });
                }}
                placeholder="添加备注…"
                className="w-full p-2.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs"
              />
            </div>

            {/* Footer Actions */}
            <div className="mt-auto pt-3 border-t border-[var(--border)] flex items-center gap-2">
              <button
                onClick={() => updateMut.mutate({ restockFlag: !part.restockFlag })}
                className={`flex-1 py-2 rounded text-xs font-medium cursor-pointer transition ${
                  part.restockFlag ? 'tint-warning' : 'border border-[var(--border)] hover-surface'
                }`}
              >
                {part.restockFlag ? '移出补货' : '+ 补货清单'}
              </button>
              <button
                onClick={() => {
                  onClose();
                  onJumpStorage(part.containerId, part.slotCode);
                }}
                className="px-3 py-2 rounded border border-[var(--border)] text-xs hover-surface cursor-pointer"
              >
                查看位置
              </button>
              <button
                onClick={() => onPrintLabel(part)}
                className="p-2 rounded border border-[var(--border)] hover-surface cursor-pointer"
                title="打印标签"
              >
                <Printer className="w-4 h-4" />
              </button>
              <button
                onClick={() => {
                  if (confirm(`确认删除「${part.name}」？`)) deleteMut.mutate();
                }}
                className="p-2 rounded border border-[var(--border)] text-[var(--error)] hover-surface cursor-pointer"
                title="删除"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
