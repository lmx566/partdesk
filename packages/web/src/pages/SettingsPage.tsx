import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Database, Download, Upload } from 'lucide-react';
import {
  PURCHASE_CHANNELS,
  type AppSettingsDTO,
  type AuthStatusDTO,
  type ContainerDTO,
} from '@partdesk/shared';
import { api } from '../api/client';
import { SecuritySettingsCard } from '../components/SecuritySettingsCard';

const AI_PRESETS = [
  { label: '通义千问 VL', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max' },
  { label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-72B-Instruct' },
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5vl:7b' },
] as const;

interface SettingsPageProps {
  containers: ContainerDTO[];
  authStatus?: AuthStatusDTO;
  onLoggedOut?: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function Toggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`w-9 h-5 rounded-full transition relative cursor-pointer shrink-0 ${
        checked ? 'bg-[var(--primary)]' : 'bg-[var(--border)]'
      }`}
    >
      <span
        className={`block w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
          checked ? 'translate-x-[19px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

export function SettingsPage({
  containers,
  authStatus,
  onLoggedOut,
  onNotify,
}: SettingsPageProps) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);

  const [aiBaseUrl, setAiBaseUrl] = useState('');
  const [aiModel, setAiModel] = useState('');
  const [aiApiKey, setAiApiKey] = useState('');
  const [rtspUrl, setRtspUrl] = useState('');
  const [rtspPreview, setRtspPreview] = useState<{ dataUrl: string; latencyMs: number } | null>(
    null
  );

  const { data, isLoading } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.getSettings(),
  });

  useEffect(() => {
    if (!data?.settings) return;
    setAiBaseUrl(data.settings.aiBaseUrl || '');
    setAiModel(data.settings.aiModel || '');
    setRtspUrl(data.settings.rtspUrl || '');
  }, [data?.settings]);

  const testRtspMut = useMutation({
    mutationFn: () => api.testRtsp(rtspUrl.trim() || undefined),
    onSuccess: (res) => {
      setRtspPreview({ dataUrl: res.snapshotDataUrl, latencyMs: res.latencyMs });
      onNotify(`RTSP 连接成功（${res.latencyMs}ms）`);
    },
    onError: (e) => {
      setRtspPreview(null);
      onNotify((e as Error).message, 'error');
    },
  });

  const testAiMut = useMutation({
    mutationFn: () =>
      api.testAiConnection({
        aiBaseUrl: aiBaseUrl.trim(),
        aiApiKey: aiApiKey.trim() || undefined,
        aiModel: aiModel.trim(),
      }),
    onSuccess: (res) => onNotify(`连接成功：${res.reply || 'OK'}`),
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const { data: mappingsRes } = useQuery({
    queryKey: ['bom-mappings'],
    queryFn: () => api.listBomMappings(),
  });
  const mappings = mappingsRes?.items ?? [];

  const delMapMut = useMutation({
    mutationFn: (id: string) => api.deleteBomMapping(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bom-mappings'] });
      onNotify('已删除映射');
    },
  });

  const clearMapsMut = useMutation({
    mutationFn: () => api.clearBomMappings(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bom-mappings'] });
      onNotify('已清空全部映射记忆');
    },
  });

  const patchMut = useMutation({
    mutationFn: (
      patch: Partial<AppSettingsDTO> & { aiApiKey?: string; clearAiApiKey?: boolean }
    ) => api.updateSettings(patch),
    onSuccess: (next) => {
      qc.setQueryData(['settings'], next);
      setAiApiKey('');
      onNotify('已保存');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const handleRestore = async (file: File) => {
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const res = await api.restoreJson({ ...json, mode: 'merge' });
      qc.invalidateQueries();
      onNotify(`已恢复 ${res.parts} 项器件`);
    } catch (e) {
      onNotify((e as Error).message, 'error');
    }
  };

  if (isLoading || !data) {
    return (
      <div className="p-5 max-w-2xl mx-auto text-xs text-[var(--muted)]">加载中…</div>
    );
  }

  const { settings, storage } = data;
  const selectCls =
    'px-2.5 py-1 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs';

  return (
    <div className="p-4 md:p-5 space-y-4 max-w-2xl w-full mx-auto">
      <div className="pb-2 border-b border-[var(--border)]">
        <h1 className="text-base font-semibold">设置</h1>
      </div>

      {/* Card 0: Auth, 2FA, API Tokens & Sessions */}
      {authStatus && (
        <SecuritySettingsCard
          authStatus={authStatus}
          onNotify={onNotify}
          onLoggedOut={() => onLoggedOut?.()}
        />
      )}

      {/* Card 1: LCSC & Asset Downloads */}
      <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
        <div className="px-4 py-2.5 text-xs font-semibold text-[var(--muted)]">
          嘉立创与附件
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">入库 / 同步时自动下载实物图</span>
          <Toggle
            checked={settings.autoDownloadImage}
            onChange={(v) => patchMut.mutate({ autoDownloadImage: v })}
          />
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">入库 / 同步时自动下载规格书 PDF</span>
          <Toggle
            checked={settings.autoDownloadDatasheet}
            onChange={(v) => patchMut.mutate({ autoDownloadDatasheet: v })}
          />
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">单份规格书体积上限 (MB)</span>
          <input
            type="number"
            min={1}
            max={100}
            defaultValue={settings.maxDatasheetSizeMb}
            onBlur={(e) => {
              const v = Math.min(100, Math.max(1, parseInt(e.target.value, 10) || 15));
              if (v !== settings.maxDatasheetSizeMb) {
                patchMut.mutate({ maxDatasheetSizeMb: v });
              }
            }}
            className="w-20 px-2.5 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs font-mono text-right"
          />
        </div>
      </div>

      {/* Card 2: AI Model Configuration */}
      <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
        <div className="px-4 py-2.5 flex items-center justify-between text-xs">
          <span className="font-semibold text-[var(--muted)]">AI 模型（OpenAI 兼容）</span>
          <Toggle
            checked={settings.aiEnabled}
            onChange={(v) => patchMut.mutate({ aiEnabled: v })}
          />
        </div>

        <div className="p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            {AI_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setAiBaseUrl(p.baseUrl);
                  setAiModel(p.model);
                }}
                className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] cursor-pointer"
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="sm:col-span-2">
              <label className="text-[var(--muted)] block mb-1">Base URL</label>
              <input
                value={aiBaseUrl}
                onChange={(e) => setAiBaseUrl(e.target.value)}
                placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
                className="w-full px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] font-mono"
              />
            </div>
            <div>
              <label className="text-[var(--muted)] block mb-1">模型名称</label>
              <input
                value={aiModel}
                onChange={(e) => setAiModel(e.target.value)}
                placeholder="qwen-vl-max / gpt-4o-mini"
                className="w-full px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] font-mono"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[var(--muted)]">API Key</label>
                {settings.aiHasApiKey && (
                  <button
                    type="button"
                    onClick={() => patchMut.mutate({ clearAiApiKey: true })}
                    className="text-[var(--error)] hover:underline cursor-pointer"
                  >
                    清除
                  </button>
                )}
              </div>
              <input
                type="password"
                value={aiApiKey}
                onChange={(e) => setAiApiKey(e.target.value)}
                placeholder={
                  settings.aiHasApiKey ? `已保存 (${settings.aiApiKeyMasked})` : 'sk-...'
                }
                className="w-full px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] font-mono"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-0.5">
            <button
              type="button"
              disabled={testAiMut.isPending || !aiBaseUrl.trim() || !aiModel.trim()}
              onClick={() => testAiMut.mutate()}
              className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] cursor-pointer disabled:opacity-40"
            >
              {testAiMut.isPending ? '测试中…' : '测试连接'}
            </button>
            <button
              type="button"
              disabled={patchMut.isPending}
              onClick={() =>
                patchMut.mutate({
                  aiEnabled: true,
                  aiBaseUrl: aiBaseUrl.trim(),
                  aiModel: aiModel.trim(),
                  ...(aiApiKey.trim() ? { aiApiKey: aiApiKey.trim() } : {}),
                })
              }
              className="px-3.5 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer hover:opacity-90 disabled:opacity-40"
            >
              保存并启用
            </button>
          </div>
        </div>
      </div>

      {/* Card 3: RTSP Camera Scanning */}
      <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
        <div className="px-4 py-2.5 flex items-center justify-between text-xs">
          <span className="font-semibold text-[var(--muted)]">RTSP 摄像机扫码</span>
          <Toggle
            checked={settings.rtspEnabled}
            onChange={(v) => patchMut.mutate({ rtspEnabled: v })}
          />
        </div>

        <div className="p-4 space-y-3 text-xs">
          <div>
            <label className="text-[var(--muted)] block mb-1">RTSP 流地址</label>
            <input
              value={rtspUrl}
              onChange={(e) => setRtspUrl(e.target.value)}
              placeholder="rtsp://admin:密码@192.168.124.xxx:554/stream1"
              className="w-full px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] font-mono"
            />
          </div>

          {rtspPreview && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[var(--muted)] font-mono">
                <span>测试画面</span>
                <span className="text-[var(--success)]">{rtspPreview.latencyMs}ms</span>
              </div>
              <img
                src={rtspPreview.dataUrl}
                alt="RTSP Preview"
                className="w-full max-h-48 object-contain rounded border border-[var(--border)] bg-black"
              />
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-0.5">
            <button
              type="button"
              disabled={testRtspMut.isPending || !rtspUrl.trim()}
              onClick={() => testRtspMut.mutate()}
              className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] cursor-pointer disabled:opacity-40"
            >
              {testRtspMut.isPending ? '测试中…' : '测试连接'}
            </button>
            <button
              type="button"
              disabled={patchMut.isPending || !rtspUrl.trim()}
              onClick={() =>
                patchMut.mutate({
                  rtspEnabled: true,
                  rtspUrl: rtspUrl.trim(),
                })
              }
              className="px-3.5 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer hover:opacity-90 disabled:opacity-40"
            >
              保存并启用
            </button>
          </div>
        </div>
      </div>

      {/* Card 4: Entry & Scan Defaults */}
      <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
        <div className="px-4 py-2.5 text-xs font-semibold text-[var(--muted)]">
          入库与扫码默认
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">默认存放容器</span>
          <select
            value={settings.defaultContainerId}
            onChange={(e) => patchMut.mutate({ defaultContainerId: e.target.value })}
            className={selectCls}
          >
            {containers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">默认采购渠道</span>
          <select
            value={settings.defaultChannel}
            onChange={(e) => patchMut.mutate({ defaultChannel: e.target.value })}
            className={selectCls}
          >
            {PURCHASE_CHANNELS.map((ch) => (
              <option key={ch} value={ch}>
                {ch}
              </option>
            ))}
          </select>
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">默认低库存预警线</span>
          <input
            type="number"
            min={0}
            max={10000}
            defaultValue={settings.defaultMinQty}
            onBlur={(e) => {
              const v = Math.max(0, parseInt(e.target.value, 10) || 0);
              if (v !== settings.defaultMinQty) {
                patchMut.mutate({ defaultMinQty: v });
              }
            }}
            className="w-20 px-2.5 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs font-mono text-right"
          />
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">扫码默认开启连续自动入库</span>
          <Toggle
            checked={settings.scanAutoAdd}
            onChange={(v) => patchMut.mutate({ scanAutoAdd: v })}
          />
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">扫码命中已有立创编号</span>
          <select
            value={settings.scanOnDuplicateLcsc}
            onChange={(e) =>
              patchMut.mutate({ scanOnDuplicateLcsc: e.target.value as 'prompt' | 'stack' })
            }
            className={selectCls}
          >
            <option value="prompt">提示确认</option>
            <option value="stack">自动叠加库存</option>
          </select>
        </div>
      </div>

      {/* Card 3: Appearance */}
      <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
        <div className="px-4 py-2.5 text-xs font-semibold text-[var(--muted)]">外观</div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">主题</span>
          <div className="inline-flex rounded border border-[var(--border)] bg-[var(--bg)] p-0.5">
            {(
              [
                ['system', '跟随系统'],
                ['light', '浅色'],
                ['dark', '暗黑'],
              ] as const
            ).map(([t, label]) => (
              <button
                key={t}
                onClick={() => patchMut.mutate({ theme: t })}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                  settings.theme === t
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                    : 'text-[var(--muted)] hover-surface'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
          <span className="font-medium text-sm">元件库默认视图</span>
          <div className="inline-flex rounded border border-[var(--border)] bg-[var(--bg)] p-0.5">
            {(
              [
                ['table', '列表'],
                ['card', '卡片'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                onClick={() => patchMut.mutate({ defaultInventoryView: m })}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                  settings.defaultInventoryView === m
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                    : 'text-[var(--muted)] hover-surface'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Card 4: Storage & Backup */}
      <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
        <div className="px-4 py-2.5 text-xs font-semibold text-[var(--muted)]">
          数据与存储
        </div>

        <div className="px-4 py-3 grid grid-cols-3 gap-2.5 text-xs">
          <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)]">
            <div className="text-[var(--muted)]">数据库</div>
            <div className="font-mono font-semibold mt-0.5">{formatBytes(storage.dbBytes)}</div>
          </div>
          <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)]">
            <div className="text-[var(--muted)]">图片 ({storage.photoCount})</div>
            <div className="font-mono font-semibold mt-0.5">{formatBytes(storage.photoBytes)}</div>
          </div>
          <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)]">
            <div className="text-[var(--muted)]">规格书 ({storage.datasheetCount})</div>
            <div className="font-mono font-semibold mt-0.5">
              {formatBytes(storage.datasheetBytes)}
            </div>
          </div>
        </div>

        <div className="px-4 py-3 flex flex-wrap items-center gap-2 text-xs">
          <a
            href="/api/v1/system/backup/db"
            className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] flex items-center gap-1.5 font-medium transition"
          >
            <Database className="w-3.5 h-3.5 text-[var(--primary)]" />
            导出 .db
          </a>
          <a
            href="/api/v1/system/backup/json"
            className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] flex items-center gap-1.5 font-medium transition"
          >
            <Download className="w-3.5 h-3.5 text-[var(--primary)]" />
            导出 JSON
          </a>
          <button
            onClick={() => fileRef.current?.click()}
            className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] flex items-center gap-1.5 font-medium transition cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-[var(--success)]" />
            从 JSON 恢复
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleRestore(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Card 5: BOM Match Memory Management */}
      <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
        <div className="px-4 py-2.5 flex items-center justify-between text-xs">
          <span className="font-semibold text-[var(--muted)]">
            BOM 匹配记忆（{mappings.length}）
          </span>
          {mappings.length > 0 && (
            <button
              onClick={() => {
                if (confirm('确认清空全部已记住的 BOM 映射？')) clearMapsMut.mutate();
              }}
              className="text-[var(--error)] hover:underline cursor-pointer"
            >
              清空全部
            </button>
          )}
        </div>
        {mappings.length === 0 ? (
          <div className="px-4 py-4 text-xs text-[var(--muted)]">暂无已记忆映射</div>
        ) : (
          <div className="max-h-56 overflow-y-auto divide-y divide-[var(--border)]">
            {mappings.map((m) => (
              <div
                key={m.id}
                className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono text-[var(--muted)] truncate">{m.bomFingerprint}</div>
                  <div className="font-medium truncate mt-0.5">
                    → {m.partName}
                    {m.partPkg ? ` (${m.partPkg})` : ''}
                  </div>
                </div>
                <button
                  onClick={() => delMapMut.mutate(m.id)}
                  className="text-[var(--muted)] hover:text-[var(--error)] hover:underline shrink-0 cursor-pointer"
                >
                  删除
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
