import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Printer, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import {
  PART_CATEGORIES,
  type AiStockQueryResultDTO,
  type ContainerDTO,
  type PartDTO,
} from '@partdesk/shared';
import { api } from '../api/client';
import { Pagination } from '../components/Pagination';

interface InventoryPageProps {
  defaultMode?: 'table' | 'card';
  aiEnabled?: boolean;
  containers: ContainerDTO[];
  onSelectPart: (id: string) => void;
  onPrintLabels: (parts: PartDTO[], title?: string) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
  focusSearchSignal: number;
}

export function InventoryPage({
  defaultMode = 'table',
  aiEnabled = false,
  containers,
  onSelectPart,
  onPrintLabels,
  onNotify,
  focusSearchSignal,
}: InventoryPageProps) {
  const qc = useQueryClient();
  const searchRef = useRef<HTMLInputElement>(null);

  const isMobileViewport = () =>
    typeof window !== 'undefined' && window.innerWidth < 768;

  const [mode, setMode] = useState<'table' | 'card'>(() =>
    isMobileViewport() ? 'card' : defaultMode
  );
  const userToggledModeRef = useRef(false);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>('全部');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [moveTargetId, setMoveTargetId] = useState('');
  const [aiResult, setAiResult] = useState<AiStockQueryResultDTO | null>(null);

  useEffect(() => {
    if (!userToggledModeRef.current && !isMobileViewport()) {
      setMode(defaultMode);
    }
  }, [defaultMode]);

  useEffect(() => {
    if (!moveTargetId && containers.length > 0) {
      setMoveTargetId(containers[0].id);
    }
  }, [containers, moveTargetId]);

  useEffect(() => {
    if (focusSearchSignal > 0) {
      searchRef.current?.focus();
    }
  }, [focusSearchSignal]);

  useEffect(() => {
    setPage(1);
    setSelectedIds([]);
  }, [search, category]);

  const { data, isLoading } = useQuery({
    queryKey: ['parts', search, category, page, pageSize],
    queryFn: () =>
      api.listParts({
        q: search.trim() || undefined,
        category: category !== '全部' && category !== '低库存' ? category : undefined,
        lowStock: category === '低库存',
        page,
        pageSize,
      }),
    placeholderData: (prev) => prev,
  });

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['parts'] });
    qc.invalidateQueries({ queryKey: ['containers'] });
    qc.invalidateQueries({ queryKey: ['stats'] });
    qc.invalidateQueries({ queryKey: ['restock'] });
  };

  const stockMut = useMutation({
    mutationFn: ({ id, delta }: { id: string; delta: number }) => api.adjustStock(id, { delta }),
    onSuccess: () => invalidateAll(),
  });

  const batchMut = useMutation({
    mutationFn: (payload: {
      ids: string[];
      action: 'move' | 'restock' | 'unrestock' | 'delete';
      containerId?: string | null;
    }) => api.batchPartAction(payload),
    onSuccess: (res) => {
      invalidateAll();
      setSelectedIds([]);
      const label =
        res.action === 'delete'
          ? '已删除'
          : res.action === 'move'
            ? '已移动'
            : '已加入补货';
      onNotify(`${label} ${res.affected} 项`);
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const batchLcscMut = useMutation({
    mutationFn: (ids: string[]) => api.batchSyncLcsc({ ids, forceImage: true }),
    onSuccess: (res) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ['settings'] });
      setSelectedIds([]);
      const extra = [
        res.downloadedImages > 0 ? `图 +${res.downloadedImages}` : '',
        res.downloadedDatasheets > 0 ? `PDF +${res.downloadedDatasheets}` : '',
      ]
        .filter(Boolean)
        .join('，');
      onNotify(
        `已匹配立创 ${res.matched}/${res.total} 项${extra ? `（${extra}）` : ''}`
      );
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const aiStockMut = useMutation({
    mutationFn: (q: string) => api.aiQueryStock(q),
    onSuccess: (res) => setAiResult(res),
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const { data: allPartsForAi } = useQuery({
    queryKey: ['parts', '', '全部'],
    queryFn: () => api.listParts(),
    enabled: Boolean(aiResult),
  });

  const items = data?.items ?? [];
  const totalPartsCount = data?.total ?? items.length;
  const equivHint = data?.equivHint ?? null;
  const catPills = ['全部', ...PART_CATEGORIES, '低库存'];

  const locationLabel = (p: PartDTO) =>
    p.slotCode ? `${p.containerName} · ${p.slotCode}` : p.containerName;

  const allChecked = items.length > 0 && items.every((i) => selectedIds.includes(i.id));
  const toggleAll = () => {
    if (allChecked) setSelectedIds([]);
    else setSelectedIds(items.map((i) => i.id));
  };
  const toggleOne = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectedParts = items.filter((i) => selectedIds.includes(i.id));

  return (
    <div className="p-4 md:p-5 space-y-3.5 max-w-6xl w-full mx-auto">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
        <h1 className="text-base font-semibold">元件库</h1>
        <div className="inline-flex rounded border border-[var(--border)] bg-[var(--card)] p-0.5">
          {(['table', 'card'] as const).map((m) => (
            <button
              key={m}
              onClick={() => {
                userToggledModeRef.current = true;
                setMode(m);
              }}
              className={`px-2.5 py-1 rounded-sm text-xs font-medium cursor-pointer transition ${
                mode === m
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                  : 'text-[var(--muted)] hover-surface'
              }`}
            >
              {m === 'table' ? '列表' : '卡片'}
            </button>
          ))}
        </div>
      </div>

      {/* Search & Category Filters */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                aiEnabled
                  ? '搜索型号、参数、封装，或输入选型问题点「AI 找料」…'
                  : '搜索型号、参数、封装、位置…'
              }
              className="w-full pl-9 pr-16 py-2 rounded bg-[var(--card)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-sm placeholder:text-[var(--placeholder)] transition"
            />
            <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
              {search && (
                <button
                  onClick={() => {
                    setSearch('');
                    setAiResult(null);
                  }}
                  className="px-1.5 py-0.5 text-xs text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                >
                  清除
                </button>
              )}
              <span className="hidden sm:inline-block px-1.5 py-0.5 rounded text-xs font-mono text-[var(--muted)] border border-[var(--border)]">
                ⌘K
              </span>
            </div>
          </div>

          {aiEnabled && (
            <button
              disabled={aiStockMut.isPending || !search.trim()}
              onClick={() => aiStockMut.mutate(search.trim())}
              className="px-3 py-2 rounded border border-[var(--border)] bg-[var(--card)] hover:border-[var(--primary)] text-xs font-medium flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-40"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--primary)]" />
              <span>{aiStockMut.isPending ? '分析中…' : 'AI 找料'}</span>
            </button>
          )}
        </div>

        {aiResult && (
          <div className="p-3 rounded bg-[var(--card)] border border-[var(--primary)] text-xs space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="text-[var(--fg)] leading-relaxed">{aiResult.answer}</div>
              <button
                onClick={() => setAiResult(null)}
                className="text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            {aiResult.matchedPartIds.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--border)]">
                {aiResult.matchedPartIds.map((pid) => {
                  const found =
                    (allPartsForAi?.items ?? items).find((p) => p.id === pid);
                  if (!found) return null;
                  return (
                    <button
                      key={pid}
                      onClick={() => onSelectPart(pid)}
                      className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] font-mono cursor-pointer"
                    >
                      {found.name} (余 {found.qty})
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-3.5 overflow-x-auto no-scrollbar border-b border-[var(--border)]">
          {catPills.map((c) => (
            <button
              key={c}
              onClick={() => setCategory(c)}
              className={`py-2 text-xs font-medium shrink-0 border-b-2 cursor-pointer transition ${
                category === c
                  ? 'border-[var(--primary)] text-[var(--fg)]'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      {equivHint && (
        <div className="text-xs font-mono text-[var(--primary)]">等效: {equivHint}</div>
      )}

      {/* Batch Action Bar */}
      {selectedIds.length > 0 && (
        <div className="px-3.5 py-2.5 rounded bg-[var(--card)] border border-[var(--primary)] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-3">
            <span className="font-medium">已选 {selectedIds.length} 项</span>
            <button
              onClick={toggleAll}
              className="text-[var(--primary)] hover:underline cursor-pointer py-0.5"
            >
              {allChecked ? '取消全选' : '全选当前'}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <select
                value={moveTargetId}
                onChange={(e) => setMoveTargetId(e.target.value)}
                className="px-2 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] text-xs"
              >
                {containers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                disabled={batchMut.isPending}
                onClick={() =>
                  batchMut.mutate({ ids: selectedIds, action: 'move', containerId: moveTargetId })
                }
                className="px-2.5 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] cursor-pointer"
              >
                移入
              </button>
            </div>
            <button
              disabled={batchMut.isPending}
              onClick={() => batchMut.mutate({ ids: selectedIds, action: 'restock' })}
              className="px-2.5 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] cursor-pointer"
            >
              加入补货
            </button>
            <button
              disabled={batchLcscMut.isPending}
              onClick={() => batchLcscMut.mutate(selectedIds)}
              className="px-2.5 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${batchLcscMut.isPending ? 'animate-spin' : ''}`} />
              {batchLcscMut.isPending ? '匹配中…' : '匹配立创'}
            </button>
            <button
              onClick={() => onPrintLabels(selectedParts, '选中器件标签')}
              className="px-2.5 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] flex items-center gap-1 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              打印标签
            </button>
            <button
              disabled={batchMut.isPending}
              onClick={() => {
                if (confirm(`确认删除选中的 ${selectedIds.length} 项元器件？`)) {
                  batchMut.mutate({ ids: selectedIds, action: 'delete' });
                }
              }}
              className="px-2.5 py-1.5 rounded border border-[var(--border)] text-[var(--error)] hover-surface cursor-pointer"
            >
              删除
            </button>
            <button
              onClick={() => setSelectedIds([])}
              className="px-1.5 py-1.5 text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* List / Card Content */}
      {isLoading ? (
        <div className="p-10 bg-[var(--card)] border border-[var(--border)] rounded text-center text-xs text-[var(--muted)]">
          加载中…
        </div>
      ) : items.length === 0 ? (
        <div className="p-10 bg-[var(--card)] border border-[var(--border)] rounded text-center text-xs text-[var(--muted)]">
          暂无元器件
        </div>
      ) : mode === 'table' ? (
        <div className="rounded bg-[var(--card)] border border-[var(--border)] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--muted)]">
                  <th className="py-2.5 px-3 w-8">
                    <input
                      type="checkbox"
                      checked={allChecked}
                      onChange={toggleAll}
                      className="accent-[var(--primary)] w-3.5 h-3.5 cursor-pointer"
                    />
                  </th>
                  <th className="py-2.5 px-3 font-medium">名称</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">封装</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">位置</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">渠道</th>
                  <th className="py-2.5 px-3.5 font-medium text-right whitespace-nowrap">库存</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] text-xs">
                {items.map((p) => {
                  const isLow = p.qty <= p.minQty;
                  const isInbox = !p.slotCode && p.containerName.includes('快递');
                  const checked = selectedIds.includes(p.id);
                  return (
                    <tr
                      key={p.id}
                      onClick={() => onSelectPart(p.id)}
                      className="hover-surface cursor-pointer transition"
                    >
                      <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleOne(p.id)}
                          className="accent-[var(--primary)] w-3.5 h-3.5 cursor-pointer"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2.5">
                          {p.thumbUrl && (
                            <img
                              src={p.thumbUrl}
                              alt=""
                              className="w-8 h-8 rounded object-contain bg-white border border-[var(--border)] shrink-0"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="font-medium text-sm text-[var(--fg)]">{p.name}</div>
                            <div className="text-[var(--muted)] mt-0.5 font-mono">
                              {p.valueRaw || p.category}
                              {p.lcscCode ? ` · ${p.lcscCode}` : ''}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap text-[var(--muted)]">
                        {p.pkgRaw || '—'}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={isInbox ? 'text-[var(--warning)]' : 'text-[var(--muted)]'}>
                          {locationLabel(p)}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[var(--muted)] whitespace-nowrap">
                        {p.channel} <span className="font-mono">¥{p.unitPrice.toFixed(2)}</span>
                      </td>
                      <td
                        className="py-2.5 px-3.5 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--bg)] overflow-hidden">
                          <button
                            onClick={() => stockMut.mutate({ id: p.id, delta: -1 })}
                            className="px-2 py-0.5 hover-surface font-mono cursor-pointer"
                          >
                            −
                          </button>
                          <span
                            className={`px-2.5 py-0.5 font-mono font-semibold tabular-nums min-w-[40px] text-center ${
                              isLow ? 'text-[var(--error)]' : ''
                            }`}
                          >
                            {p.qty}
                          </span>
                          <button
                            onClick={() => stockMut.mutate({ id: p.id, delta: 1 })}
                            className="px-2 py-0.5 hover-surface font-mono cursor-pointer"
                          >
                            +
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {items.map((p) => {
            const isLow = p.qty <= p.minQty;
            const isInbox = !p.slotCode && p.containerName.includes('快递');
            const checked = selectedIds.includes(p.id);
            return (
              <div
                key={p.id}
                onClick={() => onSelectPart(p.id)}
                className={`p-3.5 rounded bg-[var(--card)] border cursor-pointer transition flex flex-col justify-between gap-3 ${
                  checked
                    ? 'border-[var(--primary)]'
                    : 'border-[var(--border)] hover:border-[var(--primary)]'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <label
                        onClick={(e) => e.stopPropagation()}
                        className="pt-0.5 pr-0.5 cursor-pointer shrink-0 flex items-center"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleOne(p.id)}
                          className="accent-[var(--primary)] w-4 h-4 cursor-pointer"
                        />
                      </label>
                      {p.thumbUrl && (
                        <img
                          src={p.thumbUrl}
                          alt=""
                          className="w-10 h-10 rounded object-contain bg-white border border-[var(--border)] shrink-0"
                        />
                      )}
                      <span className="font-medium text-sm leading-snug break-words">{p.name}</span>
                    </div>
                    {p.pkgRaw && (
                      <span className="font-mono text-xs text-[var(--muted)] shrink-0">
                        {p.pkgRaw}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--muted)] font-mono mt-1.5 pl-6">
                    {p.valueRaw || p.category}
                    {p.lcscCode ? ` · ${p.lcscCode}` : ''} · {p.channel} ¥{p.unitPrice.toFixed(2)}
                  </div>
                </div>
                <div
                  className="pt-2 border-t border-[var(--border)] flex items-center justify-between gap-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span
                    className={`text-xs truncate ${
                      isInbox ? 'text-[var(--warning)]' : 'text-[var(--muted)]'
                    }`}
                  >
                    {locationLabel(p)}
                  </span>
                  <div className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--bg)] overflow-hidden shrink-0 text-xs">
                    <button
                      onClick={() => stockMut.mutate({ id: p.id, delta: -1 })}
                      className="px-3 py-1.5 hover-surface font-mono cursor-pointer"
                    >
                      −
                    </button>
                    <span
                      className={`px-2.5 py-1.5 font-mono font-semibold tabular-nums min-w-[36px] text-center ${
                        isLow ? 'text-[var(--error)]' : ''
                      }`}
                    >
                      {p.qty}
                    </span>
                    <button
                      onClick={() => stockMut.mutate({ id: p.id, delta: 1 })}
                      className="px-3 py-1.5 hover-surface font-mono cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Pagination
        total={totalPartsCount}
        page={page}
        pageSize={pageSize}
        pageSizeOptions={[20, 30, 50, 100]}
        onPageChange={(next) => {
          setPage(next);
          setSelectedIds([]);
        }}
        onPageSizeChange={(nextSize) => {
          setPageSize(nextSize);
          setSelectedIds([]);
        }}
      />
    </div>
  );
}
