import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import type { PartDTO } from '@partdesk/shared';
import { api } from '../api/client';
import { Pagination } from '../components/Pagination';

interface RestockPageProps {
  onSelectPart: (id: string) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export function RestockPage({ onSelectPart, onNotify }: RestockPageProps) {
  const qc = useQueryClient();
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});
  const [hideInCart, setHideInCart] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);

  const { data, isLoading } = useQuery({
    queryKey: ['restock'],
    queryFn: () => api.listRestock(),
  });

  const arriveMut = useMutation({
    mutationFn: ({ partId, addQty }: { partId: string; addQty: number }) =>
      api.arriveRestock(partId, addQty),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['restock'] });
      qc.invalidateQueries({ queryKey: ['parts'] });
      qc.invalidateQueries({ queryKey: ['stats'] });
      onNotify(`已入库 +${vars.addQty}`);
    },
  });

  const cartMut = useMutation({
    mutationFn: ({ partId, inCart }: { partId: string; inCart: boolean }) =>
      api.setRestockCart(partId, inCart),
    onMutate: async ({ partId, inCart }) => {
      const prev = qc.getQueryData<{ items: PartDTO[]; total: number }>(['restock']);
      if (prev) {
        qc.setQueryData(['restock'], {
          ...prev,
          items: prev.items.map((p) => (p.id === partId ? { ...p, inCart } : p)),
        });
      }
      return { prev };
    },
    onError: (e, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(['restock'], ctx.prev);
      onNotify((e as Error).message, 'error');
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['restock'] });
    },
  });

  const clearCartMut = useMutation({
    mutationFn: () => api.clearRestockCart(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['restock'] });
    },
  });

  const allItems = data?.items ?? [];
  const inCartCount = allItems.filter((p) => p.inCart).length;
  const items = hideInCart ? allItems.filter((p) => !p.inCart) : allItems;
  const safePage = Math.min(Math.max(1, Math.ceil(items.length / pageSize)), page);
  const pagedItems = items.slice((safePage - 1) * pageSize, safePage * pageSize);

  const getDraftQty = (partId: string, minQty: number) =>
    qtyDrafts[partId] ?? String(Math.max(10, minQty * 2));

  const copyList = () => {
    const text = items
      .map(
        (p) =>
          `${p.name}${p.pkgRaw ? ` (${p.pkgRaw})` : ''} 余${p.qty} ${p.channel}${
            p.lcscCode ? ` ${p.lcscCode}` : ''
          }`
      )
      .join('\n');
    navigator.clipboard?.writeText(text).catch(() => {});
    onNotify(`已复制 ${items.length} 项`);
  };

  return (
    <div className="p-4 md:p-5 space-y-3.5 max-w-6xl w-full mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
        <div className="flex items-center gap-3">
          <h1 className="text-base font-semibold">补货清单</h1>
          {allItems.length > 0 && (
            <div className="flex items-center gap-2 text-xs font-mono text-[var(--muted)]">
              <span>
                已加购 <strong className="text-[var(--fg)]">{inCartCount}/{allItems.length}</strong>
              </span>
              {inCartCount > 0 && (
                <button
                  type="button"
                  onClick={() => clearCartMut.mutate()}
                  className="font-sans text-[var(--muted)] hover:text-[var(--error)] hover:underline cursor-pointer"
                >
                  清空
                </button>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-3">
          {allItems.length > 0 && (
            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideInCart}
                onChange={(e) => {
                  setHideInCart(e.target.checked);
                  setPage(1);
                }}
                className="accent-[var(--primary)] cursor-pointer"
              />
              <span>仅未加购</span>
            </label>
          )}
          <button
            disabled={items.length === 0}
            onClick={copyList}
            className="px-3 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium flex items-center gap-1.5 hover:opacity-90 transition cursor-pointer disabled:opacity-50"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>复制清单</span>
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="p-10 rounded bg-[var(--card)] border border-[var(--border)] text-center text-xs text-[var(--muted)]">
          加载中…
        </div>
      ) : items.length === 0 ? (
        <div className="p-10 rounded bg-[var(--card)] border border-[var(--border)] text-center text-xs text-[var(--muted)]">
          {allItems.length === 0 ? '暂无待补货器件' : '补货清单已全部加购'}
        </div>
      ) : (
        <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
          {pagedItems.map((p) => {
            const val = getDraftQty(p.id, p.minQty);
            return (
              <div
                key={p.id}
                className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
                  p.inCart ? 'opacity-55' : ''
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <label className="pt-0.5 shrink-0 cursor-pointer" title={p.inCart ? '取消已加购' : '标记已加购'}>
                    <input
                      type="checkbox"
                      checked={p.inCart}
                      onChange={() => cartMut.mutate({ partId: p.id, inCart: !p.inCart })}
                      className="accent-[var(--primary)] w-4 h-4 cursor-pointer"
                    />
                  </label>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`font-medium text-sm ${p.inCart ? 'line-through' : ''}`}>
                        {p.name}
                      </span>
                      {p.pkgRaw && (
                        <span className="font-mono text-xs text-[var(--muted)]">{p.pkgRaw}</span>
                      )}
                      {p.inCart && (
                        <span className="text-xs text-[var(--success)] font-medium">已加购</span>
                      )}
                    </div>
                    <div className="text-xs text-[var(--muted)] font-mono mt-0.5">
                      余 <strong className="text-[var(--error)]">{p.qty}</strong> / {p.minQty} ·{' '}
                      {p.channel} ¥{p.unitPrice.toFixed(2)}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <div className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--bg)] overflow-hidden">
                    <span className="px-2 text-[var(--muted)] font-mono">+</span>
                    <input
                      type="number"
                      min={1}
                      value={val}
                      onChange={(e) => setQtyDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                      className="w-14 py-1.5 pr-1 bg-transparent font-mono text-xs focus:outline-none"
                    />
                    <button
                      disabled={arriveMut.isPending}
                      onClick={() => {
                        const addQty = Math.max(1, parseInt(val, 10) || 10);
                        arriveMut.mutate({ partId: p.id, addQty });
                      }}
                      className="px-3 py-1.5 border-l border-[var(--border)] bg-[var(--card)] hover-surface font-medium cursor-pointer"
                    >
                      到货入库
                    </button>
                  </div>
                  <button
                    onClick={() => onSelectPart(p.id)}
                    className="px-2 py-1.5 text-[var(--primary)] hover:underline cursor-pointer"
                  >
                    详情
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Pagination
        total={items.length}
        page={safePage}
        pageSize={pageSize}
        pageSizeOptions={[20, 30, 50, 100]}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
      />
    </div>
  );
}
