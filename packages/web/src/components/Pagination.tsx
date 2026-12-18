import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
  total: number;
  page: number;
  pageSize: number; // 0 means "全部" (no slicing)
  pageSizeOptions?: number[];
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}

function buildPageNumbers(current: number, totalPages: number): Array<number | '...'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages: Array<number | '...'> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  if (start > 2) pages.push('...');
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < totalPages - 1) pages.push('...');
  pages.push(totalPages);
  return pages;
}

export function Pagination({
  total,
  page,
  pageSize,
  pageSizeOptions = [20, 30, 50, 100],
  onPageChange,
  onPageSizeChange,
}: PaginationProps) {
  if (total === 0) return null;

  const isAll = pageSize === 0;
  const totalPages = isAll ? 1 : Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(totalPages, Math.max(1, page));
  const pageNums = buildPageNumbers(safePage, totalPages);

  const go = (next: number) => {
    const clamped = Math.min(totalPages, Math.max(1, next));
    if (clamped === safePage) return;
    onPageChange(clamped);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
      <div className="flex items-center gap-2.5">
        <span className="font-mono tabular-nums">
          共 <strong className="text-[var(--fg)]">{total}</strong> 条
        </span>
        <select
          value={pageSize}
          onChange={(e) => {
            onPageSizeChange(Number(e.target.value));
            onPageChange(1);
          }}
          className="px-2 py-1 rounded bg-[var(--card)] border border-[var(--border)] text-xs text-[var(--fg)] cursor-pointer focus:outline-none focus:border-[var(--primary)]"
          aria-label="每页显示条数"
        >
          {pageSizeOptions.map((opt) => (
            <option key={opt} value={opt}>
              {opt === 0 ? '显示全部' : `${opt} 条/页`}
            </option>
          ))}
        </select>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => go(safePage - 1)}
            className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--card)] hover-surface text-[var(--fg)] disabled:opacity-40 cursor-pointer flex items-center gap-0.5"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">上一页</span>
          </button>

          {/* Compact mobile page indicator */}
          <span className="sm:hidden px-2 font-mono tabular-nums text-[var(--fg)]">
            {safePage} / {totalPages}
          </span>

          {/* Desktop page number buttons */}
          <div className="hidden sm:flex items-center gap-1">
            {pageNums.map((p, idx) =>
              p === '...' ? (
                <span key={`e-${idx}`} className="px-1.5 font-mono select-none">
                  …
                </span>
              ) : (
                <button
                  key={p}
                  type="button"
                  onClick={() => go(p)}
                  className={`min-w-[28px] px-2 py-1 rounded border font-mono tabular-nums cursor-pointer transition ${
                    p === safePage
                      ? 'border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                      : 'border-[var(--border)] bg-[var(--card)] text-[var(--fg)] hover-surface'
                  }`}
                >
                  {p}
                </button>
              )
            )}
          </div>

          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => go(safePage + 1)}
            className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--card)] hover-surface text-[var(--fg)] disabled:opacity-40 cursor-pointer flex items-center gap-0.5"
          >
            <span className="hidden sm:inline">下一页</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
