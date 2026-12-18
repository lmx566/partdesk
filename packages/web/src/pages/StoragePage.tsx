import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Pencil,
  Plus,
  Printer,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ContainerDTO, PartDTO } from '@partdesk/shared';
import { api } from '../api/client';
import { Pagination } from '../components/Pagination';

interface StoragePageProps {
  containers: ContainerDTO[];
  initialContainerId: string | null;
  initialSlot: string;
  onSelectPart: (id: string) => void;
  onPrintLabels: (parts: PartDTO[], title?: string) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

function generateSlotCodes(rows: number, cols: number): string[] {
  const codes: string[] = [];
  for (let r = 0; r < rows; r++) {
    const letter = String.fromCharCode(65 + r);
    for (let c = 1; c <= cols; c++) {
      codes.push(`${letter}${c}`);
    }
  }
  return codes;
}

export function StoragePage({
  containers,
  initialContainerId,
  initialSlot,
  onSelectPart,
  onPrintLabels,
  onNotify,
}: StoragePageProps) {
  const qc = useQueryClient();

  const [activeId, setActiveId] = useState<string>('');
  const [selectedSlot, setSelectedSlot] = useState<string>('A1');
  const [swapSourceSlot, setSwapSourceSlot] = useState<string | null>(null);
  const [unslottedPickId, setUnslottedPickId] = useState<string | null>(null);

  // Free box inline multi-select, filter & pagination
  const [freeFilter, setFreeFilter] = useState('');
  const [freePage, setFreePage] = useState(1);
  const [freePageSize, setFreePageSize] = useState(24);
  const [freeSelectedIds, setFreeSelectedIds] = useState<string[]>([]);
  const [freeMoveTargetId, setFreeMoveTargetId] = useState('');

  // Quick single-part move inside slot inspector
  const [movingPartId, setMovingPartId] = useState<string | null>(null);
  const [moveTargetBoxId, setMoveTargetBoxId] = useState('');
  const [moveTargetSlot, setMoveTargetSlot] = useState('');

  // Organize / Migrate mode (supports ANY source -> ANY target)
  const [migrateMode, setMigrateMode] = useState(false);
  const [sourceBoxId, setSourceBoxId] = useState<string>('');
  const [targetBoxId, setTargetBoxId] = useState<string>('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [pickedIds, setPickedIds] = useState<string[]>([]);

  // Create / Edit container modal
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingBoxId, setEditingBoxId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formType, setFormType] = useState<'grid' | 'free'>('grid');
  const [formRows, setFormRows] = useState('3');
  const [formCols, setFormCols] = useState('4');
  const [formIsInbox, setFormIsInbox] = useState(false);

  useEffect(() => {
    if (initialContainerId) {
      setActiveId(initialContainerId);
      if (initialSlot) setSelectedSlot(initialSlot);
    } else if ((!activeId || !containers.some((c) => c.id === activeId)) && containers.length > 0) {
      const firstGrid = containers.find((c) => c.type === 'grid');
      setActiveId((firstGrid || containers[0]).id);
    }
  }, [containers, initialContainerId, initialSlot, activeId]);

  useEffect(() => {
    setFreePage(1);
  }, [activeId, freeFilter]);

  const { data: partsRes } = useQuery({
    queryKey: ['parts', '', '全部'],
    queryFn: () => api.listParts(),
  });
  const allParts: PartDTO[] = partsRes?.items ?? [];

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['parts'] });
    qc.invalidateQueries({ queryKey: ['containers'] });
    qc.invalidateQueries({ queryKey: ['stats'] });
  };

  const createBoxMut = useMutation({
    mutationFn: () =>
      api.createContainer({
        name: formName.trim(),
        type: formType,
        rows: formType === 'grid' ? Math.min(20, Math.max(1, parseInt(formRows, 10) || 3)) : null,
        cols: formType === 'grid' ? Math.min(20, Math.max(1, parseInt(formCols, 10) || 4)) : null,
      }),
    onSuccess: (created) => {
      invalidateAll();
      setActiveId(created.id);
      if (created.type === 'grid') setSelectedSlot('A1');
      setModalMode(null);
      onNotify('已新建容器');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const updateBoxMut = useMutation({
    mutationFn: () =>
      api.updateContainer(editingBoxId!, {
        name: formName.trim(),
        type: formType,
        rows: formType === 'grid' ? Math.min(20, Math.max(1, parseInt(formRows, 10) || 3)) : null,
        cols: formType === 'grid' ? Math.min(20, Math.max(1, parseInt(formCols, 10) || 4)) : null,
        isInbox: formIsInbox,
      }),
    onSuccess: () => {
      invalidateAll();
      setModalMode(null);
      onNotify('已保存容器设置');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const reorderMut = useMutation({
    mutationFn: (ids: string[]) => api.reorderContainers(ids),
    onSuccess: () => {
      invalidateAll();
      onNotify('已更新顺序');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const deleteBoxMut = useMutation({
    mutationFn: (id: string) => api.deleteContainer(id),
    onSuccess: () => {
      invalidateAll();
      setActiveId('');
      onNotify('已删除容器');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const migrateMut = useMutation({
    mutationFn: (moves: Array<{ partId: string; containerId: string | null; slotCode: string }>) =>
      api.migrateParts(moves),
    onSuccess: (res) => {
      invalidateAll();
      setPickedIds([]);
      setFreeSelectedIds([]);
      setSwapSourceSlot(null);
      setUnslottedPickId(null);
      setMovingPartId(null);
      onNotify(`已移动 ${res.moved} 项`);
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const activeBox = containers.find((c) => c.id === activeId) || containers[0];
  const unassignedCount = useMemo(
    () => allParts.filter((p) => !p.containerId).length,
    [allParts]
  );

  // Keep freeMoveTargetId valid (prefer another container)
  useEffect(() => {
    if (!activeBox) return;
    const other = containers.find((c) => c.id !== activeBox.id);
    if (
      !freeMoveTargetId ||
      freeMoveTargetId === activeBox.id ||
      !containers.some((c) => c.id === freeMoveTargetId)
    ) {
      setFreeMoveTargetId(other?.id || activeBox.id);
    }
  }, [containers, activeBox, freeMoveTargetId]);

  const openCreateModal = () => {
    setModalMode('create');
    setEditingBoxId(null);
    setFormName('');
    setFormType('grid');
    setFormRows('3');
    setFormCols('4');
    setFormIsInbox(false);
  };

  const openEditModal = (box: ContainerDTO) => {
    setModalMode('edit');
    setEditingBoxId(box.id);
    setFormName(box.name);
    setFormType(box.type);
    setFormRows(String(box.rows || 3));
    setFormCols(String(box.cols || 4));
    setFormIsInbox(box.isInbox);
  };

  const shiftContainerOrder = (boxId: string, delta: -1 | 1) => {
    const idx = containers.findIndex((c) => c.id === boxId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= containers.length) return;
    const ids = containers.map((c) => c.id);
    [ids[idx], ids[nextIdx]] = [ids[nextIdx], ids[idx]];
    reorderMut.mutate(ids);
  };

  const enterMigrateMode = (preferredSourceId?: string, preferredTargetId?: string) => {
    if (containers.length === 0) {
      onNotify('请先新建容器', 'error');
      openCreateModal();
      return;
    }
    const inbox = containers.find((c) => c.isInbox) || containers[0];
    const firstGrid = containers.find((c) => c.type === 'grid');

    const src =
      preferredSourceId ??
      (activeBox && !preferredTargetId ? activeBox.id : inbox.id);
    const tgt =
      preferredTargetId ??
      containers.find((c) => c.id !== src && c.type === 'grid')?.id ??
      containers.find((c) => c.id !== src)?.id ??
      firstGrid?.id ??
      src;

    setSourceBoxId(src);
    setTargetBoxId(tgt);
    setPickedIds([]);
    setSourceFilter('');
    setSwapSourceSlot(null);
    setUnslottedPickId(null);
    setMigrateMode(true);
  };

  // Compute free slots for a grid box, optionally starting from a clicked slot
  const getAvailableSlots = (box: ContainerDTO, startFromCode?: string): string[] => {
    const codes = generateSlotCodes(box.rows || 3, box.cols || 4);
    const occupied = new Set(
      allParts
        .filter((p) => p.containerId === box.id && p.slotCode)
        .map((p) => p.slotCode.toUpperCase())
    );
    const ordered = startFromCode
      ? [...codes.slice(Math.max(0, codes.indexOf(startFromCode))), ...codes.slice(0, Math.max(0, codes.indexOf(startFromCode)))]
      : codes;
    return ordered.filter((code) => !occupied.has(code));
  };

  // Batch place parts into a target container (grid: sequentially fill empty slots; free: direct move)
  const batchMoveToContainer = (
    partIds: string[],
    target: ContainerDTO,
    startSlot?: string
  ) => {
    if (partIds.length === 0) return;
    if (target.type === 'free') {
      migrateMut.mutate(partIds.map((partId) => ({ partId, containerId: target.id, slotCode: '' })));
      return;
    }
    // Single item clicked on a specific slot -> put right into that slot (even if sharing)
    if (partIds.length === 1 && startSlot) {
      migrateMut.mutate([{ partId: partIds[0], containerId: target.id, slotCode: startSlot }]);
      setSelectedSlot(startSlot);
      return;
    }
    // Multi-select -> fill empty slots sequentially (starting from startSlot if clicked)
    const freeSlots = getAvailableSlots(target, startSlot);
    if (startSlot && !freeSlots.includes(startSlot)) {
      freeSlots.unshift(startSlot);
    }
    if (freeSlots.length === 0) {
      onNotify(`「${target.name}」已无空位`, 'error');
      return;
    }
    const moves = partIds.map((partId, idx) => ({
      partId,
      containerId: target.id,
      slotCode: freeSlots[idx] || freeSlots[freeSlots.length - 1],
    }));
    migrateMut.mutate(moves);
    if (moves[0]) setSelectedSlot(moves[0].slotCode);
  };

  // Handle clicking a grid slot (in either Browse mode or Migrate mode)
  const handleSlotClick = (box: ContainerDTO, code: string) => {
    // 1. Migrate mode with picked parts -> place directly
    if (migrateMode) {
      if (pickedIds.length === 0) {
        onNotify('请先在左侧选择要移入的零件', 'error');
        return;
      }
      batchMoveToContainer(pickedIds, box, code);
      return;
    }

    // 2. Placing an unslotted/out-of-bounds part inside the same grid box
    if (unslottedPickId) {
      migrateMut.mutate([{ partId: unslottedPickId, containerId: box.id, slotCode: code }]);
      setSelectedSlot(code);
      return;
    }

    // 3. Swapping two slots inside the same grid box
    if (swapSourceSlot) {
      if (swapSourceSlot === code) {
        setSwapSourceSlot(null);
        return;
      }
      const srcParts = allParts.filter(
        (p) => p.containerId === box.id && p.slotCode.toUpperCase() === swapSourceSlot
      );
      const dstParts = allParts.filter(
        (p) => p.containerId === box.id && p.slotCode.toUpperCase() === code
      );
      const moves = [
        ...srcParts.map((p) => ({ partId: p.id, containerId: box.id, slotCode: code })),
        ...dstParts.map((p) => ({ partId: p.id, containerId: box.id, slotCode: swapSourceSlot })),
      ];
      if (moves.length > 0) {
        migrateMut.mutate(moves);
        setSelectedSlot(code);
      } else {
        setSwapSourceSlot(null);
      }
      return;
    }

    setSelectedSlot(code);
    setMovingPartId(null);
  };

  const renderGrid = (box: ContainerDTO, inMigrateTarget = false) => {
    const rows = box.rows || 3;
    const cols = box.cols || 4;
    const boxParts = allParts.filter((p) => p.containerId === box.id);
    const validCodes = generateSlotCodes(rows, cols);
    const validSet = new Set(validCodes);

    const unslottedParts = boxParts.filter(
      (p) => !p.slotCode || !validSet.has(p.slotCode.toUpperCase())
    );

    const slots = validCodes.map((code) => ({
      code,
      items: boxParts.filter((p) => p.slotCode.toUpperCase() === code),
    }));

    return (
      <div className="p-4 rounded bg-[var(--card)] border border-[var(--border)] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold text-sm truncate">{box.name}</span>
            <span className="text-xs font-mono text-[var(--muted)] shrink-0">
              {rows}×{cols}
            </span>
            {box.isInbox && (
              <span className="text-[11px] px-1.5 py-0.5 rounded tint-warning shrink-0">待整理</span>
            )}
          </div>

          {!inMigrateTarget && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => openEditModal(box)}
                className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] text-xs flex items-center gap-1 cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
                编辑
              </button>
              {boxParts.length > 0 && (
                <button
                  onClick={() => {
                    const sorted = [...boxParts].sort((a, b) =>
                      (a.slotCode || '').localeCompare(b.slotCode || '')
                    );
                    onPrintLabels(sorted, `${box.name} 标签`);
                  }}
                  className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] text-xs flex items-center gap-1 cursor-pointer"
                >
                  <Printer className="w-3 h-3" />
                  打印标签
                </button>
              )}
              {!box.isInbox && containers.length > 1 && (
                <button
                  onClick={() => {
                    if (confirm(`确认删除容器「${box.name}」？（零件将退回默认待整理盒，不会删除）`)) {
                      deleteBoxMut.mutate(box.id);
                    }
                  }}
                  className="p-1.5 rounded text-[var(--muted)] hover:text-[var(--error)] hover-surface cursor-pointer"
                  title="删除容器"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Unslotted / Out-of-bounds parts inside this grid box */}
        {!inMigrateTarget && unslottedParts.length > 0 && (
          <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--warning)] space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-[var(--warning)]">
                未分配格位（{unslottedParts.length} 项）
              </span>
              <button
                type="button"
                disabled={migrateMut.isPending}
                onClick={() =>
                  batchMoveToContainer(
                    unslottedParts.map((p) => p.id),
                    box
                  )
                }
                className="px-2.5 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-40"
              >
                <Sparkles className="w-3 h-3" />
                自动分配空位
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {unslottedParts.map((p) => {
                const picked = unslottedPickId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setSwapSourceSlot(null);
                      setUnslottedPickId(picked ? null : p.id);
                    }}
                    className={`px-2 py-1 rounded border text-left cursor-pointer transition ${
                      picked
                        ? 'tint-primary border-[var(--primary)]'
                        : 'bg-[var(--card)] border-[var(--border)] hover:border-[var(--primary)]'
                    }`}
                  >
                    <span>{p.name}</span>
                    {p.slotCode && (
                      <span className="ml-1 font-mono text-[var(--muted)]">({p.slotCode})</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Swap / Unslotted placement hint banner */}
        {!inMigrateTarget && (swapSourceSlot || unslottedPickId) && (
          <div className="px-3 py-1.5 rounded tint-primary flex items-center justify-between gap-2 text-xs">
            <span>
              {swapSourceSlot
                ? `已选格位 ${swapSourceSlot} → 点击任意另一格位互换位置`
                : `已选「${allParts.find((p) => p.id === unslottedPickId)?.name}」→ 点击目标格位放入`}
            </span>
            <button
              onClick={() => {
                setSwapSourceSlot(null);
                setUnslottedPickId(null);
              }}
              className="underline cursor-pointer shrink-0"
            >
              取消
            </button>
          </div>
        )}

        <div className="overflow-x-auto pb-1">
          <div
            className="grid gap-2"
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(84px, 1fr))` }}
          >
            {slots.map(({ code, items }) => {
              const first = items[0];
              const isSel = selectedSlot === code && !inMigrateTarget;
              const isSwapSrc = swapSourceSlot === code;
              const highlightTarget =
                (inMigrateTarget && pickedIds.length > 0) ||
                Boolean(unslottedPickId) ||
                (Boolean(swapSourceSlot) && !isSwapSrc);

              if (first) {
                const isLow = items.some((p) => p.qty <= p.minQty);
                return (
                  <div
                    key={code}
                    onClick={() => handleSlotClick(box, code)}
                    className={`rounded p-2.5 cursor-pointer flex flex-col justify-between min-h-[82px] bg-[var(--bg)] border transition ${
                      isSwapSrc
                        ? 'tint-primary border-[var(--primary)]'
                        : isSel
                          ? 'border-[var(--primary)]'
                          : highlightTarget
                            ? 'border-[var(--border)] hover:border-[var(--primary)]'
                            : 'border-[var(--border)] hover:border-[var(--primary)]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono text-[var(--muted)]">{code}</span>
                      <div className="flex items-center gap-1">
                        {items.length > 1 && (
                          <span className="text-[11px] font-mono px-1 rounded tint-muted">
                            {items.length}项
                          </span>
                        )}
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isLow ? 'bg-[var(--error)]' : 'bg-[var(--success)]'
                          }`}
                        />
                      </div>
                    </div>
                    <div className="text-xs font-medium leading-tight line-clamp-2 my-1">
                      {first.name}
                    </div>
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-[var(--muted)] truncate">{first.pkgRaw || '-'}</span>
                      <span className={`font-semibold ${isLow ? 'text-[var(--error)]' : ''}`}>
                        ×{first.qty}
                      </span>
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={code}
                  onClick={() => handleSlotClick(box, code)}
                  className={`rounded p-2.5 cursor-pointer flex flex-col justify-between min-h-[82px] border border-dashed transition ${
                    highlightTarget
                      ? 'border-[var(--primary)] hover-surface'
                      : isSel
                        ? 'border-[var(--primary)]'
                        : 'border-[var(--border)] hover:border-[var(--primary)]'
                  }`}
                >
                  <span className="text-xs font-mono text-[var(--muted)]">{code}</span>
                  <div
                    className={`text-center text-xs ${
                      highlightTarget
                        ? 'text-[var(--primary)] font-medium'
                        : 'text-[var(--muted)] opacity-40'
                    }`}
                  >
                    {highlightTarget ? (swapSourceSlot ? '移到此格' : '+ 放入') : '+'}
                  </div>
                  <span />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  // Migrate mode derived lists
  const sourceParts = useMemo(() => {
    const raw =
      sourceBoxId === '__unassigned__'
        ? allParts.filter((p) => !p.containerId)
        : allParts.filter((p) => p.containerId === sourceBoxId);
    const q = sourceFilter.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.pkgRaw.toLowerCase().includes(q) ||
        p.valueRaw.toLowerCase().includes(q) ||
        p.slotCode.toLowerCase().includes(q)
    );
  }, [allParts, sourceBoxId, sourceFilter]);

  const targetBox = containers.find((c) => c.id === targetBoxId) || containers[0];
  const allSourcePicked =
    sourceParts.length > 0 && sourceParts.every((p) => pickedIds.includes(p.id));

  return (
    <div className="p-4 md:p-5 space-y-3.5 max-w-6xl w-full mx-auto">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
        <h1 className="text-base font-semibold">收纳盒</h1>
        <div className="flex items-center gap-2">
          <button
            onClick={openCreateModal}
            className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--card)] text-xs font-medium flex items-center gap-1.5 hover:border-[var(--primary)] transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建容器</span>
          </button>
          <button
            onClick={() => {
              if (migrateMode) {
                setMigrateMode(false);
                setPickedIds([]);
              } else {
                enterMigrateMode();
              }
            }}
            className={`px-3 py-1.5 rounded text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
              migrateMode
                ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                : 'border border-[var(--border)] bg-[var(--card)] hover:border-[var(--primary)]'
            }`}
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            <span>{migrateMode ? '退出整理' : '整理模式'}</span>
          </button>
        </div>
      </div>

      {/* Container Switcher Cards (hidden during migrate mode to keep focus clean) */}
      {!migrateMode && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {containers.map((c) => {
            const isActive = activeBox?.id === c.id;
            const badge =
              c.type === 'grid' && c.rows && c.cols
                ? `${c.occupiedSlots}/${c.rows * c.cols}`
                : `${c.partCount}`;
            return (
              <div
                key={c.id}
                onClick={() => {
                  setActiveId(c.id);
                  setSwapSourceSlot(null);
                  setUnslottedPickId(null);
                  setFreeSelectedIds([]);
                  setFreeFilter('');
                  setMovingPartId(null);
                  if (c.type === 'grid') setSelectedSlot('A1');
                }}
                className={`px-3.5 py-2.5 rounded bg-[var(--card)] border cursor-pointer transition flex items-center justify-between gap-2 ${
                  isActive
                    ? 'border-[var(--primary)]'
                    : 'border-[var(--border)] hover:border-[var(--primary)]'
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-medium text-sm truncate">{c.name}</span>
                  {c.isInbox && (
                    <span className="text-[11px] text-[var(--warning)] shrink-0">待整理</span>
                  )}
                </div>
                <span className="text-xs font-mono text-[var(--muted)] shrink-0">{badge}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* ==================== MIGRATE / ORGANIZE MODE ==================== */}
      {migrateMode && targetBox ? (
        <div className="space-y-3">
          {/* Source -> Target Selector Bar */}
          <div className="p-3 rounded bg-[var(--card)] border border-[var(--primary)] flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--muted)]">从</span>
                <select
                  value={sourceBoxId}
                  onChange={(e) => {
                    setSourceBoxId(e.target.value);
                    setPickedIds([]);
                  }}
                  className="px-2 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] text-xs font-medium"
                >
                  {containers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.partCount})
                    </option>
                  ))}
                  {unassignedCount > 0 && (
                    <option value="__unassigned__">未分配容器 ({unassignedCount})</option>
                  )}
                </select>
              </div>
              <ArrowRight className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--muted)]">移入</span>
                <select
                  value={targetBoxId}
                  onChange={(e) => setTargetBoxId(e.target.value)}
                  className="px-2 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] text-xs font-medium"
                >
                  {containers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.type === 'grid' && c.rows && c.cols
                        ? ` (${c.occupiedSlots}/${c.rows * c.cols})`
                        : ` (${c.partCount})`}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              onClick={() => {
                setMigrateMode(false);
                setPickedIds([]);
              }}
              className="px-3 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer shrink-0"
            >
              完成
            </button>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            {/* Left: Source Parts Picker */}
            <div className="xl:col-span-4 p-4 rounded bg-[var(--card)] border border-[var(--border)] space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 cursor-pointer font-medium">
                    <input
                      type="checkbox"
                      checked={allSourcePicked}
                      onChange={() =>
                        setPickedIds(allSourcePicked ? [] : sourceParts.map((p) => p.id))
                      }
                      className="accent-[var(--primary)] w-3.5 h-3.5 cursor-pointer"
                    />
                    <span>全选 ({sourceParts.length})</span>
                  </label>
                  {pickedIds.length > 0 && (
                    <span className="font-mono text-[var(--primary)]">已选 {pickedIds.length}</span>
                  )}
                </div>
                {pickedIds.length > 0 && (
                  <button
                    disabled={migrateMut.isPending}
                    onClick={() => batchMoveToContainer(pickedIds, targetBox)}
                    className="px-2.5 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer disabled:opacity-40 shrink-0"
                  >
                    {targetBox.type === 'grid' ? '自动填格' : '一键移入'}
                  </button>
                )}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
                <input
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  placeholder="筛选来源零件…"
                  className="w-full pl-8 pr-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
                />
              </div>

              <div className="space-y-1.5 max-h-[440px] overflow-y-auto">
                {sourceParts.length === 0 ? (
                  <div className="p-6 text-center text-[var(--muted)]">暂无零件</div>
                ) : (
                  sourceParts.map((p) => {
                    const sel = pickedIds.includes(p.id);
                    return (
                      <div
                        key={p.id}
                        onClick={() =>
                          setPickedIds((prev) =>
                            prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id]
                          )
                        }
                        className={`p-2.5 rounded border cursor-pointer transition flex items-start gap-2 ${
                          sel
                            ? 'tint-primary border-[var(--primary)]'
                            : 'bg-[var(--bg)] border-[var(--border)] hover:border-[var(--primary)]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={sel}
                          readOnly
                          className="accent-[var(--primary)] w-3.5 h-3.5 mt-0.5 shrink-0 pointer-events-none"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium truncate">{p.name}</span>
                            <span className="font-mono shrink-0">×{p.qty}</span>
                          </div>
                          <div className="text-[var(--muted)] font-mono mt-0.5 truncate">
                            {p.slotCode ? `${p.slotCode} · ` : ''}
                            {p.pkgRaw || p.category}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right: Target Container (Grid OR Free) */}
            <div className="xl:col-span-8">
              {targetBox.type === 'grid' ? (
                renderGrid(targetBox, true)
              ) : (
                <div className="p-4 rounded bg-[var(--card)] border border-[var(--border)] space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm">{targetBox.name}</span>
                    <button
                      disabled={pickedIds.length === 0 || migrateMut.isPending}
                      onClick={() => batchMoveToContainer(pickedIds, targetBox)}
                      className="px-3 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer disabled:opacity-40"
                    >
                      移入此处 ({pickedIds.length})
                    </button>
                  </div>
                  {(() => {
                    const dstParts = allParts.filter((p) => p.containerId === targetBox.id);
                    if (dstParts.length === 0) {
                      return <div className="p-8 text-center text-[var(--muted)]">空</div>;
                    }
                    return (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {dstParts.map((p) => (
                          <div
                            key={p.id}
                            className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)] flex items-center justify-between gap-2"
                          >
                            <span className="font-medium truncate">{p.name}</span>
                            <span className="font-mono text-[var(--muted)] shrink-0">×{p.qty}</span>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : activeBox?.type === 'grid' ? (
        /* ==================== GRID BOX BROWSE MODE ==================== */
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          <div className="xl:col-span-8">{renderGrid(activeBox, false)}</div>
          <div className="xl:col-span-4 p-4 rounded bg-[var(--card)] border border-[var(--border)] space-y-3">
            {(() => {
              const slotParts = allParts.filter(
                (p) =>
                  p.containerId === activeBox.id &&
                  p.slotCode.toUpperCase() === selectedSlot.toUpperCase()
              );
              const moveTargetBox =
                containers.find((c) => c.id === moveTargetBoxId) || activeBox;
              return (
                <>
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-sm">{selectedSlot}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-xs ${
                          slotParts.length > 0 ? 'tint-success' : 'tint-muted'
                        }`}
                      >
                        {slotParts.length > 0 ? `${slotParts.length} 项` : '空'}
                      </span>
                    </div>
                    {slotParts.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setUnslottedPickId(null);
                          setSwapSourceSlot(swapSourceSlot === selectedSlot ? null : selectedSlot);
                        }}
                        className={`px-2 py-1 rounded border text-xs cursor-pointer ${
                          swapSourceSlot === selectedSlot
                            ? 'tint-primary border-[var(--primary)]'
                            : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)]'
                        }`}
                      >
                        {swapSourceSlot === selectedSlot ? '取消对调' : '对调格位'}
                      </button>
                    )}
                  </div>

                  {slotParts.length > 0 ? (
                    <div className="space-y-2.5">
                      {slotParts.map((sp) => {
                        const isMoving = movingPartId === sp.id;
                        return (
                          <div
                            key={sp.id}
                            className="p-3 rounded bg-[var(--bg)] border border-[var(--border)] space-y-2 text-xs"
                          >
                            <div className="font-medium text-sm break-words">{sp.name}</div>
                            <div className="flex flex-wrap items-center gap-2 font-mono text-[var(--muted)]">
                              {sp.pkgRaw && (
                                <span className="px-1.5 py-0.5 rounded tint-muted">{sp.pkgRaw}</span>
                              )}
                              <span>{sp.valueRaw || sp.category}</span>
                              <span>·</span>
                              <span className="text-[var(--fg)] font-semibold">×{sp.qty}</span>
                            </div>
                            {sp.note && <div className="text-[var(--muted)]">{sp.note}</div>}

                            {isMoving ? (
                              <div className="pt-2 border-t border-[var(--border)] space-y-2">
                                <div className="flex items-center gap-1.5">
                                  <select
                                    value={moveTargetBoxId}
                                    onChange={(e) => {
                                      setMoveTargetBoxId(e.target.value);
                                      setMoveTargetSlot('');
                                    }}
                                    className="flex-1 px-2 py-1 rounded bg-[var(--card)] border border-[var(--border)] text-xs"
                                  >
                                    {containers.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.name}
                                      </option>
                                    ))}
                                  </select>
                                  {moveTargetBox?.type === 'grid' && (
                                    <select
                                      value={moveTargetSlot}
                                      onChange={(e) => setMoveTargetSlot(e.target.value)}
                                      className="w-20 px-2 py-1 rounded bg-[var(--card)] border border-[var(--border)] font-mono text-xs"
                                    >
                                      <option value="">自动空位</option>
                                      {generateSlotCodes(
                                        moveTargetBox.rows || 3,
                                        moveTargetBox.cols || 4
                                      ).map((code) => (
                                        <option key={code} value={code}>
                                          {code}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                </div>
                                <div className="flex justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setMovingPartId(null)}
                                    className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--card)] cursor-pointer"
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    disabled={migrateMut.isPending}
                                    onClick={() => {
                                      if (moveTargetBox.type === 'grid' && !moveTargetSlot) {
                                        batchMoveToContainer([sp.id], moveTargetBox);
                                      } else {
                                        migrateMut.mutate([
                                          {
                                            partId: sp.id,
                                            containerId: moveTargetBox.id,
                                            slotCode:
                                              moveTargetBox.type === 'grid' ? moveTargetSlot : '',
                                          },
                                        ]);
                                      }
                                    }}
                                    className="px-3 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
                                  >
                                    确认移出
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 pt-0.5">
                                <button
                                  onClick={() => onSelectPart(sp.id)}
                                  className="flex-1 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
                                >
                                  详情
                                </button>
                                <button
                                  onClick={() => {
                                    setMovingPartId(sp.id);
                                    setMoveTargetBoxId(activeBox.id);
                                    setMoveTargetSlot('');
                                  }}
                                  className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--card)] hover:border-[var(--primary)] cursor-pointer"
                                >
                                  移动
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-5 text-center">
                      <button
                        onClick={() => enterMigrateMode(undefined, activeBox.id)}
                        className="px-3 py-1.5 rounded tint-primary text-xs font-medium cursor-pointer"
                      >
                        放入零件
                      </button>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      ) : activeBox ? (
        /* ==================== FREE BOX BROWSE MODE ==================== */
        <div className="p-4 rounded bg-[var(--card)] border border-[var(--border)] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm">{activeBox.name}</span>
              {activeBox.isInbox && (
                <span className="text-[11px] px-1.5 py-0.5 rounded tint-warning">待整理</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => openEditModal(activeBox)}
                className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] text-xs flex items-center gap-1 cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
                编辑
              </button>
              {allParts.some((p) => p.containerId === activeBox.id) && (
                <>
                  <button
                    onClick={() =>
                      onPrintLabels(
                        allParts.filter((p) => p.containerId === activeBox.id),
                        `${activeBox.name} 标签`
                      )
                    }
                    className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <Printer className="w-3 h-3" />
                    打印标签
                  </button>
                  {containers.length > 1 && (
                    <button
                      onClick={() => enterMigrateMode(activeBox.id)}
                      className="px-2.5 py-1 rounded tint-primary text-xs font-medium cursor-pointer"
                    >
                      整理移出 →
                    </button>
                  )}
                </>
              )}
              {!activeBox.isInbox && containers.length > 1 && (
                <button
                  onClick={() => {
                    if (confirm(`确认删除容器「${activeBox.name}」？（零件将退回默认待整理盒，不会删除）`)) {
                      deleteBoxMut.mutate(activeBox.id);
                    }
                  }}
                  className="p-1.5 rounded text-[var(--muted)] hover:text-[var(--error)] hover-surface cursor-pointer"
                  title="删除容器"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {(() => {
            const boxParts = allParts.filter((p) => p.containerId === activeBox.id);
            if (!boxParts.length) {
              return <div className="p-8 text-center text-xs text-[var(--muted)]">空</div>;
            }
            const q = freeFilter.trim().toLowerCase();
            const filtered = q
              ? boxParts.filter(
                  (p) =>
                    p.name.toLowerCase().includes(q) ||
                    p.pkgRaw.toLowerCase().includes(q) ||
                    p.valueRaw.toLowerCase().includes(q)
                )
              : boxParts;
            const allChecked =
              filtered.length > 0 && filtered.every((p) => freeSelectedIds.includes(p.id));
            const moveTarget = containers.find((c) => c.id === freeMoveTargetId);
            const safeFreePage = Math.min(
              Math.max(1, Math.ceil(filtered.length / freePageSize)),
              freePage
            );
            const pagedFree = filtered.slice(
              (safeFreePage - 1) * freePageSize,
              safeFreePage * freePageSize
            );

            return (
              <div className="space-y-2.5">
                {/* Inline Search & Quick Batch Move Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2.5 flex-1 min-w-[180px]">
                    <label className="flex items-center gap-1.5 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={allChecked}
                        onChange={() =>
                          setFreeSelectedIds(allChecked ? [] : filtered.map((p) => p.id))
                        }
                        className="accent-[var(--primary)] w-3.5 h-3.5 cursor-pointer"
                      />
                      <span className="text-[var(--muted)]">全选</span>
                    </label>
                    <div className="relative flex-1 max-w-xs">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
                      <input
                        value={freeFilter}
                        onChange={(e) => setFreeFilter(e.target.value)}
                        placeholder="盒内搜索…"
                        className="w-full pl-8 pr-2.5 py-1 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
                      />
                    </div>
                  </div>

                  {freeSelectedIds.length > 0 && containers.length > 1 && moveTarget && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[var(--primary)] font-medium">
                        已选 {freeSelectedIds.length} 项 →
                      </span>
                      <select
                        value={freeMoveTargetId}
                        onChange={(e) => setFreeMoveTargetId(e.target.value)}
                        className="px-2 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs"
                      >
                        {containers
                          .filter((c) => c.id !== activeBox.id)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                      <button
                        disabled={migrateMut.isPending}
                        onClick={() => batchMoveToContainer(freeSelectedIds, moveTarget)}
                        className="px-2.5 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer disabled:opacity-40"
                      >
                        移入
                      </button>
                      <button
                        onClick={() => setFreeSelectedIds([])}
                        className="px-1.5 py-1 text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {pagedFree.map((p) => {
                    const checked = freeSelectedIds.includes(p.id);
                    return (
                      <div
                        key={p.id}
                        onClick={() => onSelectPart(p.id)}
                        className={`p-3 rounded bg-[var(--bg)] border cursor-pointer transition flex items-start gap-2.5 ${
                          checked
                            ? 'border-[var(--primary)]'
                            : 'border-[var(--border)] hover:border-[var(--primary)]'
                        }`}
                      >
                        <label
                          onClick={(e) => e.stopPropagation()}
                          className="pt-0.5 shrink-0 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setFreeSelectedIds((prev) =>
                                prev.includes(p.id)
                                  ? prev.filter((x) => x !== p.id)
                                  : [...prev, p.id]
                              )
                            }
                            className="accent-[var(--primary)] w-3.5 h-3.5 cursor-pointer"
                          />
                        </label>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium truncate">{p.name}</span>
                            <span className="font-mono font-semibold shrink-0">×{p.qty}</span>
                          </div>
                          <div className="text-xs text-[var(--muted)] font-mono mt-1">
                            {p.pkgRaw || p.category} · {p.channel}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <Pagination
                  total={filtered.length}
                  page={safeFreePage}
                  pageSize={freePageSize}
                  pageSizeOptions={[12, 24, 48, 96]}
                  onPageChange={setFreePage}
                  onPageSizeChange={setFreePageSize}
                />
              </div>
            );
          })()}
        </div>
      ) : null}

      {/* Create / Edit Container Modal */}
      {modalMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalMode(null);
          }}
        >
          <div className="w-full max-w-sm bg-[var(--card)] border border-[var(--border)] rounded shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
              <span className="font-semibold text-sm">
                {modalMode === 'edit' ? '编辑容器' : '新建容器'}
              </span>
              <button
                onClick={() => setModalMode(null)}
                className="p-1.5 rounded hover-surface text-[var(--muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="text-[var(--muted)] block mb-1">名称</label>
                <input
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="A盒 / 元件柜1号"
                  className="w-full px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
                />
              </div>

              <div>
                <label className="text-[var(--muted)] block mb-1">类型</label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['grid', '分格盒'],
                      ['free', '自由盒 / 袋'],
                    ] as const
                  ).map(([t, label]) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setFormType(t)}
                      className={`py-1.5 rounded border font-medium cursor-pointer ${
                        formType === t
                          ? 'tint-primary border-[var(--primary)]'
                          : 'border-[var(--border)] text-[var(--muted)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {formType === 'grid' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[var(--muted)] block mb-1">行数 (A, B…)</label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={formRows}
                      onChange={(e) => setFormRows(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-[var(--muted)] block mb-1">列数 (1, 2…)</label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={formCols}
                      onChange={(e) => setFormCols(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] font-mono"
                    />
                  </div>
                </div>
              )}

              {modalMode === 'edit' && editingBoxId && (
                <>
                  <label className="flex items-center gap-2 cursor-pointer pt-0.5">
                    <input
                      type="checkbox"
                      checked={formIsInbox}
                      onChange={(e) => setFormIsInbox(e.target.checked)}
                      className="accent-[var(--primary)]"
                    />
                    <span>设为默认待整理盒</span>
                  </label>

                  {containers.length > 1 && (
                    <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]">
                      <span className="text-[var(--muted)]">显示顺序</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={
                            reorderMut.isPending ||
                            containers.findIndex((c) => c.id === editingBoxId) <= 0
                          }
                          onClick={() => shiftContainerOrder(editingBoxId, -1)}
                          className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        >
                          <ArrowLeft className="w-3 h-3" />
                          前移
                        </button>
                        <button
                          type="button"
                          disabled={
                            reorderMut.isPending ||
                            containers.findIndex((c) => c.id === editingBoxId) >=
                              containers.length - 1
                          }
                          onClick={() => shiftContainerOrder(editingBoxId, 1)}
                          className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        >
                          后移
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
                <button
                  onClick={() => setModalMode(null)}
                  className="px-3 py-1.5 rounded border border-[var(--border)] cursor-pointer hover-surface"
                >
                  取消
                </button>
                <button
                  disabled={
                    !formName.trim() || createBoxMut.isPending || updateBoxMut.isPending
                  }
                  onClick={() =>
                    modalMode === 'edit' ? updateBoxMut.mutate() : createBoxMut.mutate()
                  }
                  className="px-4 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer disabled:opacity-50"
                >
                  {modalMode === 'edit' ? '保存' : '创建'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
