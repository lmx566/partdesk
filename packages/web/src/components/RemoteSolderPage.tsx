import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, FlipVertical2, Radio, ScanLine } from 'lucide-react';
import { api } from '../api/client';
import { BarcodeScanner } from './BarcodeScanner';

interface RemoteSolderPageProps {
  projectId: string;
  onExit: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

interface LastScanMatch {
  bomItemId: string;
  bomName: string;
  bomPkg: string;
  designators: string[];
  matchedBy: string;
  storageLocation: string;
  receivers: number;
}

export function RemoteSolderPage({ projectId, onExit, onNotify }: RemoteSolderPageProps) {
  const qc = useQueryClient();
  const [lastMatch, setLastMatch] = useState<LastScanMatch | null>(null);
  const [lastError, setLastError] = useState('');

  const { data: project, isLoading } = useQuery({
    queryKey: ['bom-project', projectId],
    queryFn: () => api.getBomProject(projectId),
  });

  const { data: pcbRes } = useQuery({
    queryKey: ['bom-pcb', projectId],
    queryFn: () => api.getBomPcb(projectId),
  });

  const { data: settingsRes } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.getSettings(),
  });

  const solderedSet = useMemo(
    () => new Set((pcbRes?.asset?.solderedDesignators ?? []).map((s) => s.toUpperCase())),
    [pcbRes?.asset?.solderedDesignators]
  );

  const scanMut = useMutation({
    mutationFn: (raw: string) => api.resolveBomPcbScan(projectId, raw, true),
    onSuccess: (res) => {
      if (!res.matched || !res.bomItemId) {
        setLastError(res.message || '当前 BOM 未匹配到该器件');
        onNotify(res.message || '未匹配到该器件', 'error');
        return;
      }
      setLastError('');
      setLastMatch({
        bomItemId: res.bomItemId,
        bomName: res.bomName || '',
        bomPkg: res.bomPkg || '',
        designators: res.designators || [],
        matchedBy: res.matchedBy || '',
        storageLocation: res.storageLocation || '',
        receivers: res.receivers ?? 0,
      });
      onNotify(
        res.receivers && res.receivers > 0
          ? `大屏已亮出 ${res.bomName}`
          : `已定位 ${res.bomName}`
      );
    },
    onError: (e) => {
      setLastError((e as Error).message);
      onNotify((e as Error).message, 'error');
    },
  });

  const remoteMut = useMutation({
    mutationFn: (payload: Parameters<typeof api.sendBomPcbRemote>[1]) =>
      api.sendBomPcbRemote(projectId, payload),
    onSuccess: (res) => {
      if (res.asset) {
        qc.setQueryData(['bom-pcb', projectId], { asset: res.asset });
      }
      if (res.stockSync && (res.stockSync.issued > 0 || res.stockSync.reverted > 0)) {
        qc.invalidateQueries({ queryKey: ['bom-project', projectId] });
        qc.invalidateQueries({ queryKey: ['parts'] });
        if (res.stockSync.issued > 0) {
          onNotify(`已焊并自动出库 ${res.stockSync.issued} 个`);
        } else if (res.stockSync.reverted > 0) {
          onNotify(`已取消并退回库存 ${res.stockSync.reverted} 个`);
        }
      }
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const totalDes = useMemo(() => {
    if (!project) return 0;
    const s = new Set<string>();
    for (const item of project.items) {
      for (const d of item.designators.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)) {
        s.add(d.toUpperCase());
      }
    }
    return s.size;
  }, [project]);

  const activeDone =
    lastMatch &&
    lastMatch.designators.length > 0 &&
    lastMatch.designators.every((d) => solderedSet.has(d.toUpperCase()));

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex flex-col">
      {/* Compact Sticky Top Bar */}
      <header className="px-3.5 py-2.5 bg-[var(--card)] border-b border-[var(--border)] flex items-center justify-between gap-2 sticky top-0 z-20">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onExit}
            className="p-1.5 rounded border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer shrink-0"
            title="返回主界面"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-[var(--primary)] shrink-0" />
              <span className="truncate">{project?.name || '无线扫码焊接'}</span>
            </div>
            <div className="text-[11px] font-mono text-[var(--muted)]">
              已焊 {solderedSet.size}/{totalDes}
            </div>
          </div>
        </div>

        <div className="inline-flex rounded border border-[var(--border)] overflow-hidden text-xs shrink-0">
          <button
            type="button"
            onClick={() => remoteMut.mutate({ action: 'flip', side: 'top' })}
            className="px-2.5 py-1.5 bg-[var(--bg)] hover-surface cursor-pointer"
          >
            顶层
          </button>
          <button
            type="button"
            onClick={() => remoteMut.mutate({ action: 'flip', side: 'bottom' })}
            className="px-2.5 py-1.5 border-l border-[var(--border)] bg-[var(--bg)] hover-surface flex items-center gap-1 cursor-pointer"
          >
            <FlipVertical2 className="w-3 h-3" />
            <span>底层</span>
          </button>
        </div>
      </header>

      <main className="p-3.5 max-w-lg w-full mx-auto space-y-3 flex-1">
        {isLoading ? (
          <div className="p-8 text-center text-xs text-[var(--muted)]">加载项目中…</div>
        ) : !project ? (
          <div className="p-8 text-center text-xs text-[var(--error)]">未找到对应的 BOM 项目</div>
        ) : (
          <>
            {/* Scanner Card */}
            <div className="p-3 bg-[var(--card)] border border-[var(--border)] rounded space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-medium">
                <ScanLine className="w-3.5 h-3.5 text-[var(--primary)]" />
                <span>扫料袋二维码 / 输 C 编号或位号，电脑大屏实时亮板</span>
              </div>
              <BarcodeScanner
                rtspEnabled={Boolean(settingsRes?.settings?.rtspEnabled)}
                loading={scanMut.isPending}
                onDecoded={(txt) => scanMut.mutate(txt)}
                onSearchSubmit={(txt) => scanMut.mutate(txt)}
              />
            </div>

            {lastError && (
              <div className="px-3 py-2 rounded border border-[var(--error)] text-xs text-[var(--error)] bg-[var(--card)]">
                {lastError}
              </div>
            )}

            {/* Matched Result & One-Tap Solder Toggle */}
            {lastMatch && (
              <div className="p-3.5 bg-[var(--card)] border border-[var(--primary)] rounded space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-base break-words">{lastMatch.bomName}</div>
                    <div className="text-xs font-mono text-[var(--muted)] mt-0.5">
                      {lastMatch.bomPkg || '-'} · {lastMatch.storageLocation}
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-[var(--primary)] shrink-0">
                    {lastMatch.receivers > 0 ? `已同步 ${lastMatch.receivers} 屏` : lastMatch.matchedBy}
                  </span>
                </div>

                {/* Per-Designator Tap Buttons */}
                <div className="flex flex-wrap gap-1.5">
                  {lastMatch.designators.map((des) => {
                    const done = solderedSet.has(des.toUpperCase());
                    return (
                      <button
                        key={des}
                        type="button"
                        onClick={() =>
                          remoteMut.mutate({
                            action: 'solder',
                            bomItemId: lastMatch.bomItemId,
                            designators: [des],
                            soldered: !done,
                            label: `${des} ${!done ? '已焊' : '取消已焊'}`,
                          })
                        }
                        className={`px-2.5 py-1.5 rounded border font-mono text-xs cursor-pointer ${
                          done
                            ? 'border-[var(--success)] text-[var(--success)] line-through opacity-75'
                            : 'border-[var(--primary)] text-[var(--primary)] bg-[var(--bg)]'
                        }`}
                      >
                        {des}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  disabled={remoteMut.isPending}
                  onClick={() => {
                    const next = !activeDone;
                    remoteMut.mutate({
                      action: 'solder',
                      bomItemId: lastMatch.bomItemId,
                      designators: lastMatch.designators,
                      soldered: next,
                      label: `${lastMatch.bomName} ${next ? '已焊' : '取消已焊'}`,
                    });
                    onNotify(next ? '已标记本组已焊' : '已撤销已焊');
                  }}
                  className={`w-full py-2.5 rounded text-sm font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
                    activeDone
                      ? 'border border-[var(--success)] text-[var(--success)] bg-[var(--bg)]'
                      : 'bg-[var(--primary)] text-[var(--primary-fg)]'
                  }`}
                >
                  <Check className="w-4 h-4" />
                  <span>
                    {activeDone
                      ? '本组已焊（点击撤销）'
                      : `标记本组 ${lastMatch.designators.length} 处已焊`}
                  </span>
                </button>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
