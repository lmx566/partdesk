import { lazy, Suspense, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  Layers,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  normalizePackage,
  type BomItemDTO,
  type BomMatchType,
  type BomProjectDetailDTO,
  type BomProjectStatus,
  type BomUpdateDiffDTO,
  type MergedShortfallResponseDTO,
} from '@partdesk/shared';
import { api } from '../api/client';
import { Pagination } from '../components/Pagination';

const Pcb3dSolderView = lazy(() =>
  import('../components/Pcb3dSolderView').then((m) => ({ default: m.Pcb3dSolderView }))
);

interface BomPageProps {
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

const STATUS_META: Record<BomProjectStatus, { label: string; cls: string }> = {
  preparing: { label: '备料中', cls: 'text-[var(--muted)]' },
  building: { label: '焊接中', cls: 'text-[var(--primary)]' },
  completed: { label: '已完工', cls: 'text-[var(--success)]' },
};

const MATCH_LABEL: Record<BomMatchType, { txt: string; cls: string }> = {
  exact: { txt: '精确', cls: 'text-[var(--success)]' },
  smart: { txt: '智能', cls: 'text-[var(--primary)]' },
  memory: { txt: '记忆', cls: 'text-[var(--primary)]' },
  candidate: { txt: '相似', cls: 'text-[var(--warning)]' },
  missing: { txt: '未匹配', cls: 'text-[var(--muted)]' },
};

type MatchFilter = 'all' | 'need_buy' | 'missing' | 'low' | 'ok' | 'issued';
type ShortfallScope = 'all' | 'missing' | 'low';

interface ShortfallDisplayRow {
  key: string;
  itemIds: string[];
  bomName: string;
  bomPkg: string;
  designators: string;
  remainingQty: number;
  stockQty: number;
  shortfall: number;
  lcscCode: string;
  isMissing: boolean;
  mergedCount: number;
  inCart: boolean;
}

function buildShortfallRows(
  items: BomItemDTO[],
  scope: ShortfallScope,
  merge: boolean
): ShortfallDisplayRow[] {
  if (!merge) {
    return items
      .filter((i) => {
        if (i.shortfall <= 0) return false;
        if (scope === 'missing') return !i.matchedPart;
        if (scope === 'low') return Boolean(i.matchedPart);
        return true;
      })
      .map((i) => ({
        key: i.id,
        itemIds: [i.id],
        bomName: i.bomName,
        bomPkg: i.bomPkg,
        designators: i.designators,
        remainingQty: i.remainingQty,
        stockQty: i.matchedPart ? i.matchedPart.qty : 0,
        shortfall: i.shortfall,
        lcscCode: i.matchedPart?.lcscCode || i.bomLcsc || '',
        isMissing: !i.matchedPart,
        mergedCount: 1,
        inCart: i.inCart,
      }));
  }

  interface Agg {
    key: string;
    itemIds: string[];
    bomName: string;
    bomPkg: string;
    designators: Set<string>;
    remainingQty: number;
    stockQty: number;
    lcscCode: string;
    isMissing: boolean;
    mergedCount: number;
    inCartCount: number;
  }

  const aggMap = new Map<string, Agg>();
  for (const i of items) {
    if (i.remainingQty <= 0) continue;
    const pkgNorm = normalizePackage(i.bomPkg) || i.bomPkg.trim().toUpperCase();
    const lcsc = i.bomLcsc.trim().toUpperCase();
    const key = i.matchedPart
      ? `part:${i.matchedPart.id}`
      : lcsc
        ? `lcsc:${lcsc}`
        : `name:${i.bomName.trim().toLowerCase()}::${pkgNorm}`;
    let agg = aggMap.get(key);
    if (!agg) {
      agg = {
        key,
        itemIds: [],
        bomName: i.matchedPart ? i.matchedPart.name : i.bomName,
        bomPkg: i.matchedPart ? i.matchedPart.pkgRaw || i.bomPkg : i.bomPkg,
        designators: new Set<string>(),
        remainingQty: 0,
        stockQty: i.matchedPart ? i.matchedPart.qty : 0,
        lcscCode: i.matchedPart?.lcscCode || lcsc,
        isMissing: !i.matchedPart,
        mergedCount: 0,
        inCartCount: 0,
      };
      aggMap.set(key, agg);
    }
    agg.itemIds.push(i.id);
    agg.remainingQty += i.remainingQty;
    agg.mergedCount += 1;
    if (i.inCart) agg.inCartCount += 1;
    if (!agg.lcscCode && lcsc) agg.lcscCode = lcsc;
    for (const d of i.designators.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)) {
      agg.designators.add(d);
    }
  }

  const rows: ShortfallDisplayRow[] = [];
  for (const agg of aggMap.values()) {
    const shortfall = Math.max(0, agg.remainingQty - agg.stockQty);
    if (shortfall <= 0) continue;
    if (scope === 'missing' && !agg.isMissing) continue;
    if (scope === 'low' && agg.isMissing) continue;
    rows.push({
      key: agg.key,
      itemIds: agg.itemIds,
      bomName: agg.bomName,
      bomPkg: agg.bomPkg,
      designators: Array.from(agg.designators).join(','),
      remainingQty: agg.remainingQty,
      stockQty: agg.stockQty,
      shortfall,
      lcscCode: agg.lcscCode,
      isMissing: agg.isMissing,
      mergedCount: agg.mergedCount,
      inCart: agg.mergedCount > 0 && agg.inCartCount === agg.mergedCount,
    });
  }
  return rows;
}

export function BomPage({ onNotify }: BomPageProps) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const revFileRef = useRef<HTMLInputElement>(null);

  const [archiveFilter, setArchiveFilter] = useState<'false' | 'true'>('false');
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mergedModalData, setMergedModalData] = useState<MergedShortfallResponseDTO | null>(null);
  const [revisionDiff, setRevisionDiff] = useState<BomUpdateDiffDTO | null>(null);

  const [subTab, setSubTab] = useState<'match' | 'pick' | 'shortfall' | 'solder3d'>('match');
  const [projPage, setProjPage] = useState(1);
  const [projPageSize, setProjPageSize] = useState(20);
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('all');
  const [matchSearch, setMatchSearch] = useState('');
  const [matchPage, setMatchPage] = useState(1);
  const [matchPageSize, setMatchPageSize] = useState(30);
  const [shortfallScope, setShortfallScope] = useState<ShortfallScope>('all');
  const [shortfallMerge, setShortfallMerge] = useState(true);
  const [hideInCart, setHideInCart] = useState(false);
  const [shortfallPage, setShortfallPage] = useState(1);
  const [shortfallPageSize, setShortfallPageSize] = useState(30);
  const [editingMeta, setEditingMeta] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftVersion, setDraftVersion] = useState('');
  const [draftNote, setDraftNote] = useState('');
  const [pickingItem, setPickingItem] = useState<BomItemDTO | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [rememberMap, setRememberMap] = useState(true);

  const { data: listRes, isLoading: listLoading } = useQuery({
    queryKey: ['bom-projects', archiveFilter],
    queryFn: () => api.listBomProjects(archiveFilter),
  });
  const projects = listRes?.items ?? [];

  const { data: queriedProject } = useQuery({
    queryKey: ['bom-project', activeProjectId],
    queryFn: () => api.getBomProject(activeProjectId!),
    enabled: Boolean(activeProjectId),
  });
  const project = activeProjectId ? queriedProject : undefined;

  const { data: pickerPartsRes } = useQuery({
    queryKey: ['parts-picker', pickerQuery],
    queryFn: () => api.listParts({ q: pickerQuery.trim() || undefined }),
    enabled: Boolean(pickingItem),
  });

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['bom-projects'] });
    if (activeProjectId) qc.invalidateQueries({ queryKey: ['bom-project', activeProjectId] });
    qc.invalidateQueries({ queryKey: ['parts'] });
    qc.invalidateQueries({ queryKey: ['stats'] });
    qc.invalidateQueries({ queryKey: ['restock'] });
  };

  const importMut = useMutation({
    mutationFn: (file: File) => api.importBomFile(file, 1),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ['bom-projects'] });
      qc.invalidateQueries({ queryKey: ['stats'] });
      setArchiveFilter('false');
      setActiveProjectId(created.id);
      setSubTab('match');
      onNotify(`已导入 ${created.itemCount} 项`);
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const updateProjMut = useMutation({
    mutationFn: ({
      id,
      data,
    }: {
      id: string;
      data: { name?: string; version?: string; note?: string; boardQty?: number; archived?: boolean };
    }) => api.updateBomProject(id, data),
    onSuccess: (updated, vars) => {
      qc.setQueryData(['bom-project', vars.id], updated);
      invalidateAll();
      if (vars.data.archived !== undefined) {
        onNotify(vars.data.archived ? '已归档' : '已恢复');
        setActiveProjectId(null);
      }
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const deleteProjMut = useMutation({
    mutationFn: (id: string) => api.deleteBomProject(id),
    onSuccess: (_res, deletedId) => {
      qc.removeQueries({ queryKey: ['bom-project', deletedId] });
      setSelectedIds((prev) => prev.filter((x) => x !== deletedId));
      setActiveProjectId(null);
      invalidateAll();
      onNotify('已删除');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const updateItemMut = useMutation({
    mutationFn: ({
      itemId,
      data,
    }: {
      itemId: string;
      data: {
        matchedPartId?: string | null;
        matchNote?: string;
        remember?: boolean;
        picked?: boolean;
        inCart?: boolean;
      };
    }) => api.updateBomItem(activeProjectId!, itemId, data),
    onSuccess: (updated) => {
      qc.setQueryData(['bom-project', activeProjectId], updated);
      invalidateAll();
    },
  });

  const cartMut = useMutation({
    mutationFn: (payload: { itemIds?: string[]; inCart?: boolean; clearAll?: boolean }) =>
      api.setBomItemsCart(activeProjectId!, payload),
    onMutate: async (payload) => {
      if (!activeProjectId) return;
      const key = ['bom-project', activeProjectId];
      const prev = qc.getQueryData<BomProjectDetailDTO>(key);
      if (prev) {
        const idSet = new Set(payload.itemIds ?? []);
        qc.setQueryData<BomProjectDetailDTO>(key, {
          ...prev,
          items: prev.items.map((it) => {
            if (payload.clearAll) return { ...it, inCart: false };
            if (idSet.has(it.id) && payload.inCart !== undefined) {
              return { ...it, inCart: payload.inCart };
            }
            return it;
          }),
        });
      }
      return { prev };
    },
    onError: (e, _vars, ctx) => {
      if (ctx?.prev && activeProjectId) {
        qc.setQueryData(['bom-project', activeProjectId], ctx.prev);
      }
      onNotify((e as Error).message, 'error');
    },
    onSuccess: (updated) => {
      qc.setQueryData(['bom-project', activeProjectId], updated);
    },
  });

  const issueItemMut = useMutation({
    mutationFn: ({ itemId, qty }: { itemId: string; qty?: number }) =>
      api.issueBomItem(activeProjectId!, itemId, qty),
    onSuccess: (res) => {
      qc.setQueryData(['bom-project', activeProjectId], res.project);
      invalidateAll();
      onNotify(`已出库 ×${res.issued}`);
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const revertItemMut = useMutation({
    mutationFn: ({ itemId, qty }: { itemId: string; qty?: number }) =>
      api.revertBomItem(activeProjectId!, itemId, qty),
    onSuccess: (res) => {
      qc.setQueryData(['bom-project', activeProjectId], res.project);
      invalidateAll();
      onNotify(`已退回 ×${res.reverted}`);
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const issueReadyMut = useMutation({
    mutationFn: () => api.issueReadyBom(activeProjectId!),
    onSuccess: (res) => {
      qc.setQueryData(['bom-project', activeProjectId], res.project);
      invalidateAll();
      onNotify(res.issuedCount > 0 ? `已出库 ${res.issuedCount} 项就绪器件` : '暂无可出库就绪项');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const rematchMut = useMutation({
    mutationFn: () => api.rematchBom(activeProjectId!),
    onSuccess: (updated) => {
      qc.setQueryData(['bom-project', activeProjectId], updated);
      invalidateAll();
      onNotify('已重新匹配');
    },
  });

  const revertAllMut = useMutation({
    mutationFn: () => api.revertBom(activeProjectId!),
    onSuccess: (res) => {
      qc.setQueryData(['bom-project', activeProjectId], res.project);
      invalidateAll();
      onNotify('已撤销整单出库');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const mergeShortfallMut = useMutation({
    mutationFn: (ids: string[]) => api.mergeBomShortfall(ids),
    onSuccess: (res) => setMergedModalData(res),
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const updateRevMut = useMutation({
    mutationFn: (file: File) => api.updateBomRevision(activeProjectId!, file),
    onSuccess: (res) => {
      qc.setQueryData(['bom-project', activeProjectId], res.project);
      invalidateAll();
      setRevisionDiff(res.diff);
      onNotify(`已更新至 ${res.project.version}`);
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const openProject = (id: string) => {
    setActiveProjectId(id);
    setSubTab('match');
    setMatchFilter('all');
    setMatchSearch('');
    setMatchPage(1);
    setShortfallScope('all');
    setShortfallMerge(true);
    setHideInCart(false);
    setShortfallPage(1);
    setEditingMeta(false);
    setRevisionDiff(null);
  };

  const startEditMeta = () => {
    if (!project) return;
    setDraftName(project.name);
    setDraftVersion(project.version);
    setDraftNote(project.note);
    setEditingMeta(true);
  };

  const saveEditMeta = () => {
    if (!project || !draftName.trim()) return;
    updateProjMut.mutate({
      id: project.id,
      data: { name: draftName.trim(), version: draftVersion.trim() || 'v1.0', note: draftNote },
    });
    setEditingMeta(false);
  };

  const copyShortfall = (rows: ShortfallDisplayRow[]) => {
    if (!project) return;
    const txt = rows
      .map(
        (r) =>
          `${r.bomName}${r.bomPkg ? ` (${r.bomPkg})` : ''} 缺${r.shortfall}${
            r.lcscCode ? ` ${r.lcscCode}` : ''
          }${r.designators ? ` [${r.designators}]` : ''}`
      )
      .join('\n');
    navigator.clipboard?.writeText(txt).catch(() => {});
    onNotify(`已复制 ${rows.length} 项采购明细`);
  };

  const copyMergedShortfall = () => {
    if (!mergedModalData) return;
    const txt = mergedModalData.items
      .map(
        (r) =>
          `${r.name} (${r.pkg}) 缺${r.shortfall}${r.lcscCode ? ` ${r.lcscCode}` : ''} [${r.sources
            .map((s) => `${s.projectName}×${s.qty}`)
            .join('+')}]`
      )
      .join('\n');
    navigator.clipboard?.writeText(txt).catch(() => {});
    onNotify(`已复制 ${mergedModalData.items.length} 项合并缺料`);
  };

  const fileInputEl = (
    <input
      ref={fileRef}
      type="file"
      accept=".csv,.xlsx,.xls,.tsv"
      className="hidden"
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) importMut.mutate(f);
        e.target.value = '';
      }}
    />
  );

  // ==================== LEVEL 1: PROJECT LIST ====================
  if (!activeProjectId) {
    return (
      <div className="p-4 md:p-5 space-y-4 max-w-6xl w-full mx-auto">
        {fileInputEl}

        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
          <div className="flex items-center gap-4">
            <h1 className="text-base font-semibold">BOM 项目</h1>
            <div className="flex items-center gap-3 text-xs">
              {(
                [
                  ['false', '进行中'],
                  ['true', '已归档'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  onClick={() => {
                    setArchiveFilter(val);
                    setSelectedIds([]);
                    setProjPage(1);
                  }}
                  className={`pb-0.5 border-b-2 transition cursor-pointer ${
                    archiveFilter === val
                      ? 'border-[var(--primary)] text-[var(--fg)] font-medium'
                      : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {selectedIds.length > 0 && (
              <button
                disabled={mergeShortfallMut.isPending}
                onClick={() => mergeShortfallMut.mutate(selectedIds)}
                className="px-3 py-1.5 rounded border border-[var(--primary)] text-[var(--primary)] text-xs font-medium flex items-center gap-1.5 hover-surface cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>合并缺料 ({selectedIds.length})</span>
              </button>
            )}
            <button
              disabled={importMut.isPending}
              onClick={() => fileRef.current?.click()}
              className="px-3 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium flex items-center gap-1.5 hover:opacity-90 transition cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>导入 BOM</span>
            </button>
          </div>
        </div>

        {listLoading ? (
          <div className="p-10 bg-[var(--card)] border border-[var(--border)] rounded text-center text-xs text-[var(--muted)]">
            加载中…
          </div>
        ) : projects.length === 0 ? (
          <div
            onClick={() => archiveFilter === 'false' && fileRef.current?.click()}
            className={`p-14 bg-[var(--card)] border border-dashed border-[var(--border)] rounded text-center space-y-2 ${
              archiveFilter === 'false' ? 'hover:border-[var(--primary)] cursor-pointer' : ''
            }`}
          >
            <Upload className="w-5 h-5 mx-auto text-[var(--muted)]" />
            <div className="text-sm text-[var(--muted)]">
              {archiveFilter === 'false' ? '导入嘉立创 EDA CSV / XLSX' : '暂无已归档项目'}
            </div>
          </div>
        ) : (
          <>
            {/* Mobile Project Cards */}
            {(() => {
              const safeProjPage = Math.min(
                Math.max(1, Math.ceil(projects.length / projPageSize)),
                projPage
              );
              const pagedProjects = projects.slice(
                (safeProjPage - 1) * projPageSize,
                safeProjPage * projPageSize
              );
              return (
                <>
                  <div className="md:hidden space-y-2.5">
                    {pagedProjects.map((p) => {
                const sm = STATUS_META[p.status] || STATUS_META.preparing;
                const pct =
                  p.itemCount > 0 ? Math.round((p.issuedItemCount / p.itemCount) * 100) : 0;
                const checked = selectedIds.includes(p.id);
                return (
                  <div
                    key={p.id}
                    onClick={() => openProject(p.id)}
                    className={`p-3.5 rounded bg-[var(--card)] border cursor-pointer space-y-2.5 ${
                      checked ? 'border-[var(--primary)]' : 'border-[var(--border)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <label
                          onClick={(e) => e.stopPropagation()}
                          className="pt-0.5 shrink-0 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelect(p.id)}
                            className="accent-[var(--primary)] w-4 h-4 cursor-pointer"
                          />
                        </label>
                        <div className="min-w-0">
                          <div className="font-medium text-sm text-[var(--fg)] break-words leading-snug">
                            {p.name}
                          </div>
                          <div className="text-xs font-mono text-[var(--muted)] mt-0.5">
                            {p.version} · {p.boardQty} 套
                            {p.unitCost > 0 ? ` · ¥${p.unitCost.toFixed(2)}` : ''}
                          </div>
                          {p.note && (
                            <div className="text-xs text-[var(--muted)] mt-0.5 break-words">
                              {p.note}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className={`text-xs font-medium shrink-0 whitespace-nowrap ${sm.cls}`}>
                        {sm.label}
                      </span>
                    </div>

                    <div className="pt-2 border-t border-[var(--border)] flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <div className="flex-1 max-w-[120px] h-1.5 bg-[var(--border)] overflow-hidden">
                          <div
                            className="h-full"
                            style={{
                              width: `${pct}%`,
                              background:
                                p.status === 'completed' ? 'var(--success)' : 'var(--primary)',
                            }}
                          />
                        </div>
                        <span className="font-mono tabular-nums text-[var(--muted)] whitespace-nowrap">
                          {p.issuedItemCount}/{p.itemCount}
                        </span>
                      </div>
                      <span className="font-mono whitespace-nowrap shrink-0">
                        {p.shortfallItemCount > 0 ? (
                          <span className="text-[var(--error)] font-medium">
                            缺 {p.shortfallItemCount} 项
                          </span>
                        ) : (
                          <span className="text-[var(--success)]">料齐</span>
                        )}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Project Table */}
            <div className="hidden md:block bg-[var(--card)] border border-[var(--border)] rounded overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]">
                      <th className="py-2.5 px-3 w-8" />
                      <th className="py-2.5 px-3 font-medium">项目</th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">状态</th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">出库进度</th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">套数 / 成本</th>
                      <th className="py-2.5 px-3.5 font-medium text-right whitespace-nowrap">缺料</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {pagedProjects.map((p) => {
                      const sm = STATUS_META[p.status] || STATUS_META.preparing;
                      const pct =
                        p.itemCount > 0 ? Math.round((p.issuedItemCount / p.itemCount) * 100) : 0;
                      const checked = selectedIds.includes(p.id);
                      return (
                        <tr
                          key={p.id}
                          onClick={() => openProject(p.id)}
                          className="hover-surface cursor-pointer"
                        >
                          <td className="py-3 px-3" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSelect(p.id)}
                              className="accent-[var(--primary)] w-3.5 h-3.5 cursor-pointer"
                            />
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-sm text-[var(--fg)]">{p.name}</span>
                              <span className="font-mono text-[var(--muted)]">{p.version}</span>
                            </div>
                            {p.note && <div className="text-[var(--muted)] mt-0.5">{p.note}</div>}
                          </td>
                          <td className={`py-3 px-3 whitespace-nowrap font-medium ${sm.cls}`}>
                            {sm.label}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <div className="w-20 h-1.5 bg-[var(--border)] overflow-hidden">
                                <div
                                  className="h-full"
                                  style={{
                                    width: `${pct}%`,
                                    background:
                                      p.status === 'completed' ? 'var(--success)' : 'var(--primary)',
                                  }}
                                />
                              </div>
                              <span className="font-mono tabular-nums text-[var(--muted)]">
                                {p.issuedItemCount}/{p.itemCount}
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-3 font-mono whitespace-nowrap text-[var(--muted)]">
                            {p.boardQty} 套{p.unitCost > 0 ? ` · ¥${p.unitCost.toFixed(2)}` : ''}
                          </td>
                          <td className="py-3 px-3.5 text-right font-mono whitespace-nowrap">
                            {p.shortfallItemCount > 0 ? (
                              <span className="text-[var(--error)] font-medium">
                                缺 {p.shortfallItemCount} 项
                              </span>
                            ) : (
                              <span className="text-[var(--success)]">料齐</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            <Pagination
              total={projects.length}
              page={safeProjPage}
              pageSize={projPageSize}
              pageSizeOptions={[20, 50, 100]}
              onPageChange={setProjPage}
              onPageSizeChange={setProjPageSize}
            />
                </>
              );
            })()}
          </>
        )}

        {/* Merged Shortfall Modal */}
        {mergedModalData && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 drawer-backdrop"
            onClick={(e) => {
              if (e.target === e.currentTarget) setMergedModalData(null);
            }}
          >
            <div className="w-full max-w-2xl max-h-[85vh] flex flex-col bg-[var(--card)] border border-[var(--border)] rounded-md shadow-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-sm">
                    合并缺料（{mergedModalData.projects.length} 个项目）
                  </span>
                  {mergedModalData.conflictCount > 0 && (
                    <span className="text-xs font-medium text-[var(--warning)]">
                      · {mergedModalData.conflictCount} 项跨项目抢料
                    </span>
                  )}
                </div>
                <button
                  onClick={() => setMergedModalData(null)}
                  className="p-1 rounded hover-surface text-[var(--muted)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="px-4 py-2 border-b border-[var(--border)] bg-[var(--bg)] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
                <div className="text-[var(--muted)] font-mono">
                  {mergedModalData.projects.map((p) => `${p.name}×${p.boardQty}`).join(' / ')}
                </div>
                {mergedModalData.items.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={copyMergedShortfall}
                      className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--card)] hover-surface flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      复制
                    </button>
                    <a
                      href={`/api/v1/bom/merge-shortfall.csv?ids=${encodeURIComponent(
                        mergedModalData.projects.map((p) => p.id).join(',')
                      )}&format=lcsc`}
                      className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--card)] hover-surface flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      立创配单
                    </a>
                    <a
                      href={`/api/v1/bom/merge-shortfall.csv?ids=${encodeURIComponent(
                        mergedModalData.projects.map((p) => p.id).join(',')
                      )}`}
                      className="px-2.5 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      CSV
                    </a>
                  </div>
                )}
              </div>

              <div className="overflow-auto flex-1">
                {mergedModalData.items.length === 0 ? (
                  <div className="p-10 text-center text-xs text-[var(--success)]">
                    选中项目合并后库存充足，无缺料
                  </div>
                ) : (
                  <>
                    <div className="md:hidden divide-y divide-[var(--border)] text-xs">
                      {mergedModalData.items.map((item) => (
                        <div key={item.key} className="px-4 py-3 space-y-1">
                          <div className="flex items-start justify-between gap-2">
                            <div className="font-medium text-sm break-words">
                              {item.name}
                              {item.conflict && (
                                <span className="ml-1.5 text-xs text-[var(--warning)]">[抢料]</span>
                              )}
                            </div>
                            <span className="font-mono font-semibold text-[var(--error)] whitespace-nowrap shrink-0">
                              缺 {item.shortfall}
                            </span>
                          </div>
                          <div className="font-mono text-[var(--muted)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span>{item.pkg || '-'}</span>
                            <span>
                              共需 {item.totalNeed} / 现有 {item.stockQty}
                            </span>
                            {item.lcscCode && (
                              <a
                                href={`https://so.szlcsc.com/global.html?k=${encodeURIComponent(
                                  item.lcscCode
                                )}`}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[var(--primary)] hover:underline inline-flex items-center gap-0.5"
                              >
                                {item.lcscCode}
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                          <div className="font-mono text-[var(--muted)] break-words">
                            {item.sources.map((s) => `${s.projectName}×${s.qty}`).join('，')}
                          </div>
                        </div>
                      ))}
                    </div>
                    <table className="hidden md:table w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                          <th className="py-2 px-4 font-medium">器件</th>
                          <th className="py-2 px-3 font-medium whitespace-nowrap">来源分布</th>
                          <th className="py-2 px-3 font-medium whitespace-nowrap">共需 / 现有</th>
                          <th className="py-2 px-4 font-medium text-right whitespace-nowrap">总缺口</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {mergedModalData.items.map((item) => (
                          <tr key={item.key}>
                            <td className="py-2.5 px-4">
                              <div className="font-medium text-sm">
                                {item.name}
                                {item.conflict && (
                                  <span className="ml-2 text-xs text-[var(--warning)]">[抢料]</span>
                                )}
                              </div>
                              <div className="text-[var(--muted)] font-mono">
                                {item.pkg || '-'}
                                {item.lcscCode && (
                                  <a
                                    href={`https://so.szlcsc.com/global.html?k=${encodeURIComponent(
                                      item.lcscCode
                                    )}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="ml-1.5 text-[var(--primary)] hover:underline inline-flex items-center gap-0.5"
                                  >
                                    {item.lcscCode}
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[var(--muted)]">
                              {item.sources.map((s) => `${s.projectName}×${s.qty}`).join('，')}
                            </td>
                            <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                              {item.totalNeed} / {item.stockQty}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono font-semibold text-[var(--error)] whitespace-nowrap">
                              缺 {item.shortfall}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==================== LEVEL 2: PROJECT DETAIL ====================
  if (!project) {
    return <div className="p-5 max-w-6xl mx-auto text-xs text-[var(--muted)]">加载中…</div>;
  }

  const sm = STATUS_META[project.status] || STATUS_META.preparing;
  const anyIssued = project.items.some((i) => i.issuedQty > 0);
  const readyCount = project.items.filter(
    (i) => i.matchedPart && i.remainingQty > 0 && i.matchedPart.qty >= i.remainingQty
  ).length;

  const matchCounts = {
    all: project.items.length,
    need_buy: project.items.filter((i) => i.shortfall > 0).length,
    missing: project.items.filter((i) => !i.matchedPart && i.remainingQty > 0).length,
    low: project.items.filter((i) => Boolean(i.matchedPart) && i.shortfall > 0).length,
    ok: project.items.filter((i) => i.status === 'ok' || (i.status === 'partial' && i.shortfall === 0)).length,
    issued: project.items.filter((i) => i.status === 'issued').length,
  };

  const filteredMatchItems = project.items.filter((row) => {
    if (matchFilter === 'need_buy' && row.shortfall <= 0) return false;
    if (matchFilter === 'missing' && (Boolean(row.matchedPart) || row.remainingQty <= 0)) return false;
    if (matchFilter === 'low' && (!row.matchedPart || row.shortfall <= 0)) return false;
    if (matchFilter === 'ok' && !(row.status === 'ok' || (row.status === 'partial' && row.shortfall === 0))) {
      return false;
    }
    if (matchFilter === 'issued' && row.status !== 'issued') return false;

    const kw = matchSearch.trim().toLowerCase();
    if (!kw) return true;
    const hay = [
      row.bomName,
      row.bomValue,
      row.bomPkg,
      row.designators,
      row.bomLcsc,
      row.matchedPart?.name ?? '',
      row.matchedPart?.lcscCode ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(kw);
  });

  const shortfallAllRows = buildShortfallRows(project.items, 'all', shortfallMerge);
  const shortfallMissingRows = buildShortfallRows(project.items, 'missing', shortfallMerge);
  const shortfallLowRows = buildShortfallRows(project.items, 'low', shortfallMerge);
  const scopedShortfallRows =
    shortfallScope === 'missing'
      ? shortfallMissingRows
      : shortfallScope === 'low'
        ? shortfallLowRows
        : shortfallAllRows;
  const shortfallInCartCount = scopedShortfallRows.filter((r) => r.inCart).length;
  const shortfallRows = hideInCart
    ? scopedShortfallRows.filter((r) => !r.inCart)
    : scopedShortfallRows;
  const shortfallQuery = `scope=${shortfallScope}&merge=${shortfallMerge ? '1' : '0'}${
    hideInCart ? '&excludeCart=1' : ''
  }`;

  const jumpToMatchFilter = (f: MatchFilter) => {
    setSubTab('match');
    setMatchFilter((prev) => (subTab === 'match' && prev === f ? 'all' : f));
    setMatchPage(1);
  };

  const safeMatchPage =
    matchPageSize === 0
      ? 1
      : Math.min(Math.max(1, Math.ceil(filteredMatchItems.length / matchPageSize)), matchPage);
  const pagedMatchItems =
    matchPageSize === 0
      ? filteredMatchItems
      : filteredMatchItems.slice(
          (safeMatchPage - 1) * matchPageSize,
          safeMatchPage * matchPageSize
        );

  const safeShortfallPage =
    shortfallPageSize === 0
      ? 1
      : Math.min(Math.max(1, Math.ceil(shortfallRows.length / shortfallPageSize)), shortfallPage);
  const pagedShortfallRows =
    shortfallPageSize === 0
      ? shortfallRows
      : shortfallRows.slice(
          (safeShortfallPage - 1) * shortfallPageSize,
          safeShortfallPage * shortfallPageSize
        );

  return (
    <div
      className={`p-4 md:p-5 space-y-3.5 w-full mx-auto ${
        subTab === 'solder3d' ? 'max-w-7xl' : 'max-w-6xl'
      }`}
    >
      {fileInputEl}

      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
        <button
          onClick={() => setActiveProjectId(null)}
          className="py-1.5 pr-2 text-xs text-[var(--muted)] hover:text-[var(--fg)] flex items-center gap-1 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>返回项目列表</span>
        </button>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <input
            ref={revFileRef}
            type="file"
            accept=".csv,.xlsx,.xls,.tsv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) updateRevMut.mutate(f);
              e.target.value = '';
            }}
          />
          <button
            disabled={updateRevMut.isPending}
            onClick={() => revFileRef.current?.click()}
            className="px-2.5 py-1.5 rounded border border-[var(--border)] bg-[var(--card)] hover-surface flex items-center gap-1 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>更新 BOM</span>
          </button>
          <button
            onClick={() => rematchMut.mutate()}
            className="px-2.5 py-1.5 rounded border border-[var(--border)] bg-[var(--card)] hover-surface flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>重算</span>
          </button>
          <button
            onClick={() =>
              updateProjMut.mutate({ id: project.id, data: { archived: !project.archived } })
            }
            className="px-2.5 py-1.5 rounded border border-[var(--border)] bg-[var(--card)] hover-surface flex items-center gap-1 cursor-pointer"
          >
            {project.archived ? (
              <>
                <ArchiveRestore className="w-3.5 h-3.5" />
                <span>恢复</span>
              </>
            ) : (
              <>
                <Archive className="w-3.5 h-3.5" />
                <span>归档</span>
              </>
            )}
          </button>
          <button
            onClick={() => {
              if (confirm(`确认删除项目「${project.name}」？`)) {
                deleteProjMut.mutate(project.id);
              }
            }}
            className="p-1.5 rounded border border-[var(--border)] bg-[var(--card)] hover-surface text-[var(--error)] cursor-pointer"
            title="删除项目"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Revision Diff Summary Bar */}
      {revisionDiff && (
        <div className="p-3.5 bg-[var(--card)] border border-[var(--primary)] rounded text-xs space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3 font-medium">
              <span>改版对比</span>
              <span className="text-[var(--success)] font-mono">+{revisionDiff.added.length} 新增</span>
              <span className="text-[var(--warning)] font-mono">~{revisionDiff.changed.length} 用量变更</span>
              <span className="text-[var(--error)] font-mono">-{revisionDiff.removed.length} 删减</span>
              <span className="text-[var(--muted)] font-mono">{revisionDiff.unchangedCount} 未变</span>
            </div>
            <button
              onClick={() => setRevisionDiff(null)}
              className="text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {(revisionDiff.added.length > 0 ||
            revisionDiff.changed.length > 0 ||
            revisionDiff.removed.length > 0) && (
            <div className="pt-2 border-t border-[var(--border)] space-y-1 font-mono text-[var(--muted)] max-h-36 overflow-y-auto">
              {revisionDiff.added.map((a, i) => (
                <div key={`a-${i}`} className="text-[var(--success)]">
                  + {a.bomName} ({a.bomPkg || '-'}) ×{a.perBoard} [{a.designators}]
                </div>
              ))}
              {revisionDiff.changed.map((c, i) => (
                <div key={`c-${i}`} className="text-[var(--warning)]">
                  ~ {c.bomName} ({c.bomPkg || '-'})：{c.oldPerBoard} → {c.newPerBoard}
                </div>
              ))}
              {revisionDiff.removed.map((r, i) => (
                <div key={`r-${i}`} className="text-[var(--error)]">
                  - {r.bomName} ({r.bomPkg || '-'}) ×{r.perBoard}
                  {r.revertedQty > 0 ? `（已退回库存 +${r.revertedQty}）` : ''}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Project Header & Summary Strip */}
      <div className="p-4 bg-[var(--card)] border border-[var(--border)] rounded space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {editingMeta ? (
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <input
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                className="px-2.5 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs font-medium"
              />
              <input
                value={draftVersion}
                onChange={(e) => setDraftVersion(e.target.value)}
                placeholder="v1.0"
                className="w-20 px-2 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs font-mono"
              />
              <input
                value={draftNote}
                onChange={(e) => setDraftNote(e.target.value)}
                placeholder="备注…"
                className="flex-1 min-w-[140px] px-2.5 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs"
              />
              <button
                onClick={saveEditMeta}
                className="px-2.5 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer"
              >
                保存
              </button>
              <button
                onClick={() => setEditingMeta(false)}
                className="px-2 py-1 rounded border border-[var(--border)] text-xs cursor-pointer"
              >
                取消
              </button>
            </div>
          ) : (
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-semibold text-base break-words">{project.name}</span>
                  <span className="ml-2 text-xs font-mono text-[var(--muted)] whitespace-nowrap">
                    {project.version}
                  </span>
                  <span className={`ml-1.5 text-xs font-medium whitespace-nowrap ${sm.cls}`}>
                    · {sm.label}
                  </span>
                </div>
                <button
                  onClick={startEditMeta}
                  className="p-1.5 rounded hover-surface text-[var(--muted)] cursor-pointer shrink-0"
                  title="编辑"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-xs text-[var(--muted)] font-mono mt-0.5 break-all">
                {project.filename}
                {project.unitCost > 0 ? ` · ¥${project.unitCost.toFixed(2)}/套` : ''}
                {project.note ? ` · ${project.note}` : ''}
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs text-[var(--muted)]">套数</span>
            <div className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--bg)]">
              <button
                onClick={() =>
                  updateProjMut.mutate({
                    id: project.id,
                    data: { boardQty: Math.max(1, project.boardQty - 1) },
                  })
                }
                className="px-2.5 py-1 text-sm hover-surface cursor-pointer font-mono"
              >
                −
              </button>
              <span className="px-3 py-1 text-xs font-mono font-semibold border-x border-[var(--border)] tabular-nums">
                {project.boardQty}
              </span>
              <button
                onClick={() =>
                  updateProjMut.mutate({
                    id: project.id,
                    data: { boardQty: project.boardQty + 1 },
                  })
                }
                className="px-2.5 py-1 text-sm hover-surface cursor-pointer font-mono"
              >
                +
              </button>
            </div>
          </div>
        </div>

        {/* Clean Inline KPI Row (clickable to filter) */}
        <div className="pt-2.5 border-t border-[var(--border)] flex flex-wrap items-center gap-5 text-xs">
          <button
            type="button"
            onClick={() => jumpToMatchFilter('issued')}
            className="hover:underline cursor-pointer"
          >
            已出库{' '}
            <strong className="font-mono text-[var(--success)]">
              {project.kpis.issued}/{project.kpis.total}
            </strong>
          </button>
          <button
            type="button"
            onClick={() => jumpToMatchFilter('ok')}
            className="hover:underline cursor-pointer"
          >
            就绪 <strong className="font-mono text-[var(--primary)]">{project.kpis.ok}</strong>
          </button>
          <button
            type="button"
            onClick={() => jumpToMatchFilter('low')}
            className="hover:underline cursor-pointer"
          >
            不足 <strong className="font-mono text-[var(--warning)]">{project.kpis.low}</strong>
          </button>
          <button
            type="button"
            onClick={() => jumpToMatchFilter('missing')}
            className="hover:underline cursor-pointer"
          >
            库内无 <strong className="font-mono text-[var(--error)]">{project.kpis.missing}</strong>
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)]">
        <div className="flex items-center gap-4">
          {(
            [
              ['match', '匹配明细'],
              ['pick', '捡料出库'],
              ['shortfall', shortfallAllRows.length > 0 ? `缺料单 (${shortfallAllRows.length})` : '缺料单'],
              ['solder3d', '3D 焊接'],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              onClick={() => setSubTab(t)}
              className={`pb-2 text-xs font-medium border-b-2 cursor-pointer transition ${
                subTab === t
                  ? 'border-[var(--primary)] text-[var(--fg)]'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 pb-1.5">
          {subTab === 'pick' && (
            <>
              {anyIssued && (
                <button
                  disabled={revertAllMut.isPending}
                  onClick={() => {
                    if (confirm('确认退回本项目全部已出库库存？')) revertAllMut.mutate();
                  }}
                  className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--card)] text-xs flex items-center gap-1 hover-surface cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  整单撤销
                </button>
              )}
              <button
                disabled={issueReadyMut.isPending || readyCount === 0}
                onClick={() => issueReadyMut.mutate()}
                className="px-3 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium hover:opacity-90 cursor-pointer disabled:opacity-40"
              >
                出库就绪项 ({readyCount})
              </button>
            </>
          )}
          {subTab === 'shortfall' && (
            <>
              <button
                disabled={shortfallRows.length === 0}
                onClick={() => copyShortfall(shortfallRows)}
                className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--card)] text-xs flex items-center gap-1 hover-surface cursor-pointer disabled:opacity-40"
              >
                <Copy className="w-3 h-3" />
                复制
              </button>
              <a
                href={`/api/v1/bom/projects/${project.id}/lcsc-shortfall.csv?${shortfallQuery}`}
                className={`px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--card)] text-xs flex items-center gap-1 hover-surface ${
                  shortfallRows.length === 0 ? 'pointer-events-none opacity-40' : ''
                }`}
              >
                <Download className="w-3 h-3" />
                立创配单 CSV
              </a>
              <a
                href={`/api/v1/bom/projects/${project.id}/shortfall.csv?${shortfallQuery}`}
                className={`px-2.5 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium flex items-center gap-1 ${
                  shortfallRows.length === 0 ? 'pointer-events-none opacity-40' : ''
                }`}
              >
                <Download className="w-3 h-3" />
                采购 CSV
              </a>
            </>
          )}
        </div>
      </div>

      {/* Sub-tab 1: Match Table (Desktop) / Cards (Mobile) */}
      {subTab === 'match' && (
        <>
          {/* Match Filter & Search Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ['all', '全部', matchCounts.all],
                  ['need_buy', '需采购', matchCounts.need_buy],
                  ['missing', '库内无', matchCounts.missing],
                  ['low', '库存不足', matchCounts.low],
                  ['ok', '就绪', matchCounts.ok],
                  ['issued', '已出库', matchCounts.issued],
                ] as const
              ).map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setMatchFilter(key);
                    setMatchPage(1);
                  }}
                  className={`px-2.5 py-1 rounded border cursor-pointer transition ${
                    matchFilter === key
                      ? 'border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                      : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {label}{' '}
                  <span className="font-mono opacity-80">{count}</span>
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
              {(matchFilter === 'need_buy' || matchFilter === 'missing' || matchFilter === 'low') &&
                matchCounts[matchFilter] > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setShortfallScope(matchFilter === 'need_buy' ? 'all' : matchFilter);
                      setSubTab('shortfall');
                    }}
                    className="px-2.5 py-1 rounded border border-[var(--primary)] text-[var(--primary)] bg-[var(--card)] hover-surface whitespace-nowrap cursor-pointer"
                  >
                    导出采购单
                  </button>
                )}
              <div className="relative flex-1 sm:w-48">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  value={matchSearch}
                  onChange={(e) => {
                    setMatchSearch(e.target.value);
                    setMatchPage(1);
                  }}
                  placeholder="搜器件 / 位号 / 封装…"
                  className="w-full pl-8 pr-7 py-1 rounded bg-[var(--card)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs"
                />
                {matchSearch && (
                  <button
                    type="button"
                    onClick={() => setMatchSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {filteredMatchItems.length === 0 ? (
            <div className="p-8 bg-[var(--card)] border border-[var(--border)] rounded text-center text-xs text-[var(--muted)]">
              当前筛选条件下无匹配项
            </div>
          ) : (
            <>
              {/* Mobile Match Cards */}
              <div className="md:hidden space-y-2">
                {pagedMatchItems.map((row) => {
              const ml = MATCH_LABEL[row.matchType];
              const firstCand = row.candidates[0];
              return (
                <div
                  key={row.id}
                  className="p-3 bg-[var(--card)] border border-[var(--border)] rounded text-xs space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-sm text-[var(--fg)] break-words">
                        {row.bomName}
                      </div>
                      <div className="text-[var(--muted)] font-mono mt-0.5 break-all">
                        {row.designators}
                        {row.bomPkg ? ` · ${row.bomPkg}` : ''}
                      </div>
                    </div>
                    <div className="text-right font-mono whitespace-nowrap shrink-0 space-y-0.5">
                      <div>
                        {row.status === 'issued' && (
                          <span className="text-[var(--success)] font-medium">已出库</span>
                        )}
                        {row.status === 'ok' && (
                          <span className="text-[var(--primary)] font-medium">就绪</span>
                        )}
                        {row.status === 'partial' &&
                          (row.shortfall > 0 ? (
                            <span className="text-[var(--warning)] font-medium">
                              待出 {row.remainingQty} · 缺 {row.shortfall}
                            </span>
                          ) : (
                            <span className="text-[var(--primary)] font-medium">
                              待出 {row.remainingQty}
                            </span>
                          ))}
                        {row.status === 'low' && (
                          <span className="text-[var(--warning)] font-medium">
                            缺 {row.shortfall}
                          </span>
                        )}
                        {row.status === 'missing' && (
                          <span className="text-[var(--error)] font-medium">
                            缺 {row.remainingQty}
                          </span>
                        )}
                      </div>
                      <div className="tabular-nums text-[var(--muted)]">
                        <span
                          className={
                            row.issuedQty >= row.needQty
                              ? 'text-[var(--success)] font-semibold'
                              : row.issuedQty > 0
                                ? 'text-[var(--primary)] font-semibold'
                                : 'text-[var(--fg)]'
                          }
                        >
                          {row.issuedQty}
                        </span>{' '}
                        / {row.needQty}
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-[var(--border)] space-y-1.5">
                    <div className="flex items-baseline gap-1.5 flex-wrap">
                      <span className={`font-medium shrink-0 ${ml.cls}`}>{ml.txt}</span>
                      {row.matchedPart ? (
                        <span className="text-[var(--fg)] break-words">{row.matchedPart.name}</span>
                      ) : (
                        <span className="text-[var(--muted)]">库存未匹配</span>
                      )}
                      {row.matchNote && (
                        <span className="text-[var(--muted)] font-mono">({row.matchNote})</span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {row.matchedPart ? (
                        <span className="text-[var(--muted)] font-mono">
                          {row.matchedPart.slotCode
                            ? `${row.matchedPart.containerName} · ${row.matchedPart.slotCode}`
                            : row.matchedPart.containerName}{' '}
                          · 余 {row.matchedPart.qty}
                        </span>
                      ) : (
                        <span />
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        {row.shortfall > 0 && (
                          <label
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded border cursor-pointer select-none ${
                              row.inCart
                                ? 'border-[var(--success)] text-[var(--success)]'
                                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={row.inCart}
                              onChange={() =>
                                cartMut.mutate({ itemIds: [row.id], inCart: !row.inCart })
                              }
                              className="accent-[var(--primary)] w-3.5 h-3.5 cursor-pointer"
                            />
                            <span>{row.inCart ? '已加购' : '加购'}</span>
                          </label>
                        )}
                        {row.matchedPart ? (
                          row.issuedQty === 0 && (
                            <>
                              <button
                                onClick={() => {
                                  setPickingItem(row);
                                  setPickerQuery('');
                                }}
                                className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--primary)] cursor-pointer"
                              >
                                更换
                              </button>
                              <button
                                onClick={() => {
                                  updateItemMut.mutate({
                                    itemId: row.id,
                                    data: { matchedPartId: null },
                                  });
                                  onNotify('已解绑并清除记忆');
                                }}
                                className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--error)] cursor-pointer"
                              >
                                解绑
                              </button>
                            </>
                          )
                        ) : (
                          <>
                            {firstCand && (
                              <button
                                onClick={() =>
                                  updateItemMut.mutate({
                                    itemId: row.id,
                                    data: {
                                      matchedPartId: firstCand.partId,
                                      remember: true,
                                      matchNote: firstCand.reason,
                                    },
                                  })
                                }
                                className="px-2.5 py-1 rounded border border-[var(--primary)] text-[var(--primary)] max-w-[200px] truncate cursor-pointer"
                              >
                                用 {firstCand.name}
                              </button>
                            )}
                            <button
                              onClick={() => {
                                setPickingItem(row);
                                setPickerQuery('');
                              }}
                              className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--primary)] cursor-pointer"
                            >
                              指定
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Match Table */}
          <div className="hidden md:block bg-[var(--card)] border border-[var(--border)] rounded overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]">
                    <th className="py-2.5 px-3.5 font-medium">BOM 器件</th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">已出 / 需求</th>
                    <th className="py-2.5 px-3 font-medium">匹配库存</th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">位置 / 操作</th>
                    <th className="py-2.5 px-3.5 font-medium text-right whitespace-nowrap">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {pagedMatchItems.map((row) => {
                    const ml = MATCH_LABEL[row.matchType];
                    const firstCand = row.candidates[0];
                    return (
                      <tr key={row.id} className="hover-surface">
                        <td className="py-2.5 px-3.5">
                          <div className="font-medium text-sm">{row.bomName}</div>
                          <div className="text-[var(--muted)] font-mono mt-0.5 break-all">
                            {row.designators}
                            {row.bomPkg ? ` · ${row.bomPkg}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                          <span
                            className={
                              row.issuedQty >= row.needQty
                                ? 'text-[var(--success)] font-semibold'
                                : row.issuedQty > 0
                                  ? 'text-[var(--primary)] font-semibold'
                                  : ''
                            }
                          >
                            {row.issuedQty}
                          </span>
                          <span className="text-[var(--muted)]"> / {row.needQty}</span>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className={`font-medium whitespace-nowrap ${ml.cls}`}>
                              {ml.txt}
                            </span>
                            {row.matchedPart && (
                              <span className="text-[var(--fg)]">{row.matchedPart.name}</span>
                            )}
                            {row.matchNote && (
                              <span className="text-[var(--muted)] font-mono">({row.matchNote})</span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {row.matchedPart ? (
                            <div className="flex items-center gap-2">
                              <span className="text-[var(--muted)]">
                                {row.matchedPart.slotCode
                                  ? `${row.matchedPart.containerName} · ${row.matchedPart.slotCode}`
                                  : row.matchedPart.containerName}
                              </span>
                              <span className="font-mono text-[var(--muted)]">
                                余 {row.matchedPart.qty}
                              </span>
                              {row.issuedQty === 0 && (
                                <>
                                  <button
                                    onClick={() => {
                                      setPickingItem(row);
                                      setPickerQuery('');
                                    }}
                                    className="text-[var(--primary)] hover:underline cursor-pointer"
                                  >
                                    更换
                                  </button>
                                  <button
                                    onClick={() => {
                                      updateItemMut.mutate({
                                        itemId: row.id,
                                        data: { matchedPartId: null },
                                      });
                                      onNotify('已解绑并清除记忆');
                                    }}
                                    className="text-[var(--muted)] hover:text-[var(--error)] hover:underline cursor-pointer"
                                  >
                                    解绑
                                  </button>
                                </>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center gap-2.5">
                              {firstCand && (
                                <button
                                  onClick={() =>
                                    updateItemMut.mutate({
                                      itemId: row.id,
                                      data: {
                                        matchedPartId: firstCand.partId,
                                        remember: true,
                                        matchNote: firstCand.reason,
                                      },
                                    })
                                  }
                                  className="text-[var(--primary)] hover:underline cursor-pointer max-w-[180px] truncate"
                                  title={`使用 ${firstCand.name}`}
                                >
                                  用 {firstCand.name}
                                </button>
                              )}
                              <button
                                onClick={() => {
                                  setPickingItem(row);
                                  setPickerQuery('');
                                }}
                                className="text-[var(--primary)] hover:underline cursor-pointer"
                              >
                                指定
                              </button>
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-mono whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-2">
                            {row.shortfall > 0 && (
                              <label
                                title={row.inCart ? '取消已加购' : '标记已加购'}
                                className={`inline-flex items-center gap-1 cursor-pointer select-none font-sans ${
                                  row.inCart ? 'text-[var(--success)]' : 'text-[var(--muted)] hover:text-[var(--fg)]'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={row.inCart}
                                  onChange={() =>
                                    cartMut.mutate({ itemIds: [row.id], inCart: !row.inCart })
                                  }
                                  className="accent-[var(--primary)] w-3.5 h-3.5 cursor-pointer"
                                />
                                <span>{row.inCart ? '已加购' : '加购'}</span>
                              </label>
                            )}
                            {row.status === 'issued' && (
                              <span className="text-[var(--success)] font-medium">已出库</span>
                            )}
                            {row.status === 'ok' && (
                              <span className="text-[var(--primary)] font-medium">就绪</span>
                            )}
                            {row.status === 'partial' &&
                              (row.shortfall > 0 ? (
                                <span className="text-[var(--warning)] font-medium">
                                  待出 {row.remainingQty} · 缺 {row.shortfall}
                                </span>
                              ) : (
                                <span className="text-[var(--primary)] font-medium">
                                  待出 {row.remainingQty}
                                </span>
                              ))}
                            {row.status === 'low' && (
                              <span className="text-[var(--warning)] font-medium">
                                缺 {row.shortfall}
                              </span>
                            )}
                            {row.status === 'missing' && (
                              <span className="text-[var(--error)] font-medium">
                                缺 {row.remainingQty}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          <Pagination
            total={filteredMatchItems.length}
            page={safeMatchPage}
            pageSize={matchPageSize}
            pageSizeOptions={[20, 30, 50, 100, 0]}
            onPageChange={setMatchPage}
            onPageSizeChange={setMatchPageSize}
          />
            </>
          )}
        </>
      )}

      {/* Sub-tab 2: Pick & Per-Item Issue */}
      {subTab === 'pick' &&
        (() => {
          const pickable = project.items.filter((i) => i.matchedPart);
          if (!pickable.length) {
            return (
              <div className="p-8 bg-[var(--card)] border border-[var(--border)] rounded text-center text-xs text-[var(--muted)]">
                暂无已匹配可捡器件
              </div>
            );
          }
          const groups = new Map<string, BomItemDTO[]>();
          for (const item of pickable) {
            const key = item.matchedPart!.containerName;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(item);
          }
          for (const list of groups.values()) {
            list.sort((a, b) =>
              (a.matchedPart?.slotCode || '').localeCompare(b.matchedPart?.slotCode || '')
            );
          }

          return (
            <div className="space-y-3">
              {Array.from(groups.entries()).map(([boxName, list]) => (
                <div
                  key={boxName}
                  className="bg-[var(--card)] border border-[var(--border)] rounded overflow-hidden"
                >
                  <div className="px-4 py-2 bg-[var(--bg)] border-b border-[var(--border)] flex items-center justify-between text-xs">
                    <span className="font-semibold text-[var(--fg)]">{boxName}</span>
                    <span className="font-mono text-[var(--muted)]">{list.length} 项</span>
                  </div>
                  <div className="divide-y divide-[var(--border)]">
                    {list.map((item) => {
                      const done = item.remainingQty === 0;
                      const canIssue = !done && (item.matchedPart?.qty ?? 0) > 0;
                      const issueAmt = Math.min(item.remainingQty, item.matchedPart?.qty ?? 0);
                      return (
                        <div
                          key={item.id}
                          className="px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs"
                        >
                          <div className={`min-w-0 flex-1 ${done ? 'opacity-55' : ''}`}>
                            <div className="flex items-center gap-1.5">
                              {done && <Check className="w-3.5 h-3.5 text-[var(--success)] shrink-0" />}
                              <span className={`font-medium text-sm break-words ${done ? 'line-through' : ''}`}>
                                {item.matchedPart!.name}
                              </span>
                            </div>
                            <div className="text-[var(--muted)] font-mono mt-0.5 break-all">
                              {item.designators}
                              {item.matchedPart!.slotCode ? ` · ${item.matchedPart!.slotCode}` : ''}
                            </div>
                            <div className="text-[var(--muted)] font-mono mt-0.5">
                              已出 {item.issuedQty}/{item.needQty} · 余 {item.matchedPart!.qty}
                            </div>
                          </div>

                          <div className="flex items-center justify-end gap-2 shrink-0 whitespace-nowrap">
                            {item.issuedQty > 0 && (
                              <button
                                disabled={revertItemMut.isPending}
                                onClick={() => revertItemMut.mutate({ itemId: item.id })}
                                className="px-2.5 py-1.5 rounded border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                              >
                                撤销
                              </button>
                            )}
                            {!done && (
                              <button
                                disabled={!canIssue || issueItemMut.isPending}
                                onClick={() =>
                                  issueItemMut.mutate({ itemId: item.id, qty: issueAmt })
                                }
                                className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] font-mono font-medium cursor-pointer disabled:opacity-40"
                              >
                                {canIssue ? `出库 ×${issueAmt}` : '库存不足'}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          );
        })()}

      {/* Sub-tab 3: Shortfall */}
      {subTab === 'shortfall' && (
        <div className="space-y-2.5">
          {/* Shortfall Scope & Merge Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ['all', '全部需采购', shortfallAllRows.length],
                  ['missing', '仅库内无', shortfallMissingRows.length],
                  ['low', '仅库存不足', shortfallLowRows.length],
                ] as const
              ).map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setShortfallScope(key);
                    setShortfallPage(1);
                  }}
                  className={`px-2.5 py-1 rounded border cursor-pointer transition ${
                    shortfallScope === key
                      ? 'border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                      : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {label} <span className="font-mono opacity-80">{count}</span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {scopedShortfallRows.length > 0 && (
                <div className="flex items-center gap-2 font-mono text-[var(--muted)]">
                  <span>
                    已加购{' '}
                    <strong className="text-[var(--fg)]">
                      {shortfallInCartCount}/{scopedShortfallRows.length}
                    </strong>
                  </span>
                  {shortfallInCartCount > 0 && (
                    <button
                      type="button"
                      onClick={() => cartMut.mutate({ clearAll: true })}
                      className="font-sans text-[var(--muted)] hover:text-[var(--error)] hover:underline cursor-pointer"
                    >
                      清空
                    </button>
                  )}
                </div>
              )}
              <label className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={hideInCart}
                  onChange={(e) => {
                    setHideInCart(e.target.checked);
                    setShortfallPage(1);
                  }}
                  className="accent-[var(--primary)] cursor-pointer"
                />
                <span>仅未加购</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={shortfallMerge}
                  onChange={(e) => setShortfallMerge(e.target.checked)}
                  className="accent-[var(--primary)] cursor-pointer"
                />
                <span>合并同料</span>
              </label>
            </div>
          </div>

          {shortfallRows.length === 0 ? (
            <div className="p-8 bg-[var(--card)] border border-[var(--border)] rounded text-center text-xs text-[var(--success)]">
              {shortfallAllRows.length === 0
                ? '无缺料'
                : hideInCart && scopedShortfallRows.length > 0
                  ? '当前列表已全部加购'
                  : '当前筛选范围内无缺料'}
            </div>
          ) : (
            <div className="bg-[var(--card)] border border-[var(--border)] rounded overflow-hidden">
              {/* Mobile Shortfall List */}
              <div className="md:hidden divide-y divide-[var(--border)] text-xs">
                {pagedShortfallRows.map((r) => (
                  <div
                    key={r.key}
                    className={`px-3.5 py-3 flex items-start justify-between gap-3 ${
                      r.inCart ? 'opacity-55' : ''
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <label className="pt-0.5 shrink-0 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={r.inCart}
                          onChange={() =>
                            cartMut.mutate({ itemIds: r.itemIds, inCart: !r.inCart })
                          }
                          className="accent-[var(--primary)] w-4 h-4 cursor-pointer"
                        />
                      </label>
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`font-medium text-sm text-[var(--fg)] break-words ${
                              r.inCart ? 'line-through' : ''
                            }`}
                          >
                            {r.bomName}
                          </span>
                          {r.mergedCount > 1 && (
                            <span className="font-mono text-[var(--muted)]">
                              ({r.mergedCount}行合并)
                            </span>
                          )}
                          <span
                            className={
                              r.isMissing
                                ? 'text-[var(--error)] font-medium'
                                : 'text-[var(--warning)] font-medium'
                            }
                          >
                            {r.isMissing ? '库内无' : '库存不足'}
                          </span>
                          {r.inCart && (
                            <span className="text-[var(--success)] font-medium">已加购</span>
                          )}
                        </div>
                        <div className="font-mono text-[var(--muted)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {r.bomPkg && <span>{r.bomPkg}</span>}
                          <span>
                            待出 {r.remainingQty} / 现有 {r.stockQty}
                          </span>
                          {r.lcscCode && (
                            <a
                              href={`https://so.szlcsc.com/global.html?k=${encodeURIComponent(
                                r.lcscCode
                              )}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[var(--primary)] hover:underline inline-flex items-center gap-0.5"
                            >
                              {r.lcscCode}
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        {r.designators && (
                          <div className="font-mono text-[var(--muted)] break-all">
                            {r.designators}
                          </div>
                        )}
                      </div>
                    </div>
                    <span className="font-mono font-semibold text-[var(--error)] whitespace-nowrap shrink-0">
                      缺 {r.shortfall}
                    </span>
                  </div>
                ))}
              </div>

              {/* Desktop Shortfall Table */}
              <table className="hidden md:table w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]">
                    <th className="py-2 pl-4 pr-2 font-medium w-14 whitespace-nowrap">加购</th>
                    <th className="py-2 px-3 font-medium">器件</th>
                    <th className="py-2 px-3 font-medium whitespace-nowrap">状态</th>
                    <th className="py-2 px-3 font-medium whitespace-nowrap">待出 / 现有</th>
                    <th className="py-2 px-3 font-medium whitespace-nowrap">立创编号</th>
                    <th className="py-2 px-4 font-medium text-right whitespace-nowrap">需采购</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {pagedShortfallRows.map((r) => (
                    <tr
                      key={r.key}
                      className={`hover-surface ${r.inCart ? 'opacity-55' : ''}`}
                    >
                      <td className="py-2.5 pl-4 pr-2">
                        <label className="inline-flex items-center cursor-pointer">
                          <input
                            type="checkbox"
                            checked={r.inCart}
                            onChange={() =>
                              cartMut.mutate({ itemIds: r.itemIds, inCart: !r.inCart })
                            }
                            className="accent-[var(--primary)] w-4 h-4 cursor-pointer"
                          />
                        </label>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span className={`font-medium text-sm ${r.inCart ? 'line-through' : ''}`}>
                            {r.bomName}
                          </span>
                          {r.bomPkg && <span className="font-mono text-[var(--muted)]">{r.bomPkg}</span>}
                          {r.mergedCount > 1 && (
                            <span className="font-mono text-[var(--muted)]">
                              ({r.mergedCount}行合并)
                            </span>
                          )}
                          {r.inCart && (
                            <span className="text-[var(--success)] font-medium">已加购</span>
                          )}
                        </div>
                        {r.designators && (
                          <div className="font-mono text-[var(--muted)] mt-0.5 break-all">
                            {r.designators}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={
                            r.isMissing
                              ? 'text-[var(--error)] font-medium'
                              : 'text-[var(--warning)] font-medium'
                          }
                        >
                          {r.isMissing ? '库内无' : '库存不足'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                        {r.remainingQty} / {r.stockQty}
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                        {r.lcscCode ? (
                          <a
                            href={`https://so.szlcsc.com/global.html?k=${encodeURIComponent(
                              r.lcscCode
                            )}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[var(--primary)] hover:underline inline-flex items-center gap-0.5"
                          >
                            {r.lcscCode}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="text-[var(--muted)]">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-semibold text-[var(--error)] whitespace-nowrap">
                        缺 {r.shortfall}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            total={shortfallRows.length}
            page={safeShortfallPage}
            pageSize={shortfallPageSize}
            pageSizeOptions={[20, 30, 50, 100, 0]}
            onPageChange={setShortfallPage}
            onPageSizeChange={setShortfallPageSize}
          />
        </div>
      )}

      {/* Sub-tab 4: 3D PCB Soldering Assistant */}
      {subTab === 'solder3d' && (
        <Suspense
          fallback={
            <div className="p-10 bg-[var(--card)] border border-[var(--border)] rounded text-center text-xs text-[var(--muted)]">
              正在初始化 3D 焊接引擎…
            </div>
          }
        >
          <Pcb3dSolderView
            project={project}
            onIssueItem={(itemId, qty) => issueItemMut.mutate({ itemId, qty })}
            onNotify={onNotify}
          />
        </Suspense>
      )}

      {/* Manual Match Picker Modal */}
      {pickingItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPickingItem(null);
          }}
        >
          <div className="w-full max-w-md bg-[var(--card)] border border-[var(--border)] rounded-md shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
              <span className="font-semibold text-sm truncate">
                指定匹配 · {pickingItem.bomName}
              </span>
              <button
                onClick={() => setPickingItem(null)}
                className="p-1 rounded hover-surface text-[var(--muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="搜库内元器件…"
                  className="w-full pl-8 pr-3 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs"
                />
              </div>

              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={rememberMap}
                  onChange={(e) => setRememberMap(e.target.checked)}
                  className="accent-[var(--primary)]"
                />
                <span>记住该映射关系</span>
              </label>

              <div className="max-h-64 overflow-y-auto rounded border border-[var(--border)] divide-y divide-[var(--border)]">
                {(pickerPartsRes?.items ?? []).map((p) => (
                  <div
                    key={p.id}
                    onClick={() => {
                      updateItemMut.mutate({
                        itemId: pickingItem.id,
                        data: {
                          matchedPartId: p.id,
                          remember: rememberMap,
                          matchNote: '手动指定',
                        },
                      });
                      setPickingItem(null);
                      onNotify('已绑定');
                    }}
                    className="px-3 py-2 hover-surface cursor-pointer flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{p.name}</div>
                      <div className="text-[var(--muted)] font-mono">
                        {p.pkgRaw || '-'} · {p.valueRaw || p.category}
                      </div>
                    </div>
                    <span className="font-mono shrink-0">余 {p.qty}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
