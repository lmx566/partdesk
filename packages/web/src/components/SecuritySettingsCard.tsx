import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  KeyRound,
  LogOut,
  Monitor,
  Plus,
  Shield,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { ApiTokenScope, AuthStatusDTO } from '@partdesk/shared';
import { api } from '../api/client';

interface SecuritySettingsCardProps {
  authStatus: AuthStatusDTO;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
  onLoggedOut: () => void;
}

const SCOPE_LABELS: Record<ApiTokenScope, { label: string; desc: string }> = {
  mcp: { label: 'MCP / Agent', desc: '允许 /mcp、/api/v1/agent/* 与库存/BOM 只读（推荐 AI 使用）' },
  read: { label: '只读', desc: '仅允许读取库存、收纳盒、BOM 与附件，禁止任何写入' },
  admin: { label: '管理员接口', desc: '允许除修改密码/2FA/数据恢复外的全部业务 API' },
};

function formatTime(ts: number | null | undefined): string {
  if (!ts) return '从未使用';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function summarizeUa(ua: string): string {
  if (!ua) return '未知设备';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Safari\//.test(ua) && !/Chrome\//.test(ua)
        ? 'Safari'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : '客户端';
  const os = /iPhone|iPad/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${os} · ${browser}` : browser;
}

export function SecuritySettingsCard({
  authStatus,
  onNotify,
  onLoggedOut,
}: SecuritySettingsCardProps) {
  const qc = useQueryClient();

  // Password form
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');

  // TOTP setup / disable
  const [totpSetup, setTotpSetup] = useState<{
    secret: string;
    otpauthUri: string;
    qrDataUrl: string;
  } | null>(null);
  const [totpPass, setTotpPass] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [showDisableTotp, setShowDisableTotp] = useState(false);

  // API Token create
  const [tokenName, setTokenName] = useState('');
  const [tokenScope, setTokenScope] = useState<ApiTokenScope>('mcp');
  const [tokenDays, setTokenDays] = useState<string>('');
  const [createdToken, setCreatedToken] = useState<{ token: string; name: string; scope: ApiTokenScope } | null>(
    null
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const canManage = authStatus.authEnabled && authStatus.authenticated && authStatus.authMethod === 'session';

  const { data: tokensRes } = useQuery({
    queryKey: ['auth-tokens'],
    queryFn: () => api.listTokens(),
    enabled: canManage,
  });

  const { data: sessionsRes } = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: () => api.listSessions(),
    enabled: canManage,
  });

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
      onNotify('已复制到剪贴板');
    } catch {
      onNotify('复制失败，请手动选中复制', 'error');
    }
  };

  const passMut = useMutation({
    mutationFn: () => api.changePassword({ currentPassword: curPass, newPassword: newPass }),
    onSuccess: (res) => {
      setCurPass('');
      setNewPass('');
      setConfirmPass('');
      qc.invalidateQueries({ queryKey: ['auth-sessions'] });
      onNotify(
        res.revokedOthers > 0
          ? `密码已修改，并已注销其他 ${res.revokedOthers} 台设备`
          : '密码已修改'
      );
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const startTotpMut = useMutation({
    mutationFn: async () => {
      const res = await api.setupTotp();
      const qrDataUrl = await QRCode.toDataURL(res.otpauthUri, { width: 180, margin: 1 });
      return { ...res, qrDataUrl };
    },
    onSuccess: (res) => {
      setTotpSetup(res);
      setTotpPass('');
      setTotpCode('');
      setRecoveryCodes(null);
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const enableTotpMut = useMutation({
    mutationFn: () => api.enableTotp({ password: totpPass, code: totpCode.trim() }),
    onSuccess: (res) => {
      setTotpSetup(null);
      setTotpPass('');
      setTotpCode('');
      setRecoveryCodes(res.recoveryCodes);
      qc.invalidateQueries({ queryKey: ['auth-status'] });
      onNotify('两步验证已开启，请妥善保存恢复码');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const disableTotpMut = useMutation({
    mutationFn: () => api.disableTotp({ password: totpPass, code: totpCode.trim() }),
    onSuccess: () => {
      setShowDisableTotp(false);
      setTotpPass('');
      setTotpCode('');
      qc.invalidateQueries({ queryKey: ['auth-status'] });
      onNotify('两步验证已关闭');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const createTokenMut = useMutation({
    mutationFn: () =>
      api.createToken({
        name: tokenName.trim(),
        scope: tokenScope,
        expiresInDays: tokenDays ? Number(tokenDays) : null,
      }),
    onSuccess: (res) => {
      setCreatedToken({ token: res.token, name: res.item.name, scope: res.item.scope });
      setTokenName('');
      qc.invalidateQueries({ queryKey: ['auth-tokens'] });
      onNotify('API Token 已创建，请立即保存（仅展示一次）');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const delTokenMut = useMutation({
    mutationFn: (id: string) => api.deleteToken(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['auth-tokens'] });
      onNotify('API Token 已撤销');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const revokeSesMut = useMutation({
    mutationFn: (id: string) => api.revokeSession(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['auth-sessions'] });
      onNotify('已踢出该登录会话');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const revokeOthersMut = useMutation({
    mutationFn: () => api.revokeOtherSessions(),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['auth-sessions'] });
      onNotify(res.revoked > 0 ? `已踢出其他 ${res.revoked} 台设备` : '没有其他活跃设备');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const logoutMut = useMutation({
    mutationFn: () => api.logout(),
    onSuccess: () => onLoggedOut(),
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  if (!authStatus.authEnabled) {
    return (
      <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
        <div className="px-4 py-2.5 flex items-center justify-between text-xs">
          <span className="font-semibold text-[var(--muted)] flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5" />
            安全与访问控制
          </span>
          <span className="px-2 py-0.5 rounded bg-[var(--warning)]/15 text-[var(--warning)] font-medium">
            未启用（局域网免密模式）
          </span>
        </div>
        <div className="px-4 py-3 text-xs text-[var(--muted)] leading-relaxed">
          当前环境设置了 <code className="font-mono text-[var(--fg)]">AUTH_ENABLED=false</code>（或本地开发模式），所有界面与接口均免密访问。若要部署到外网，请在 Docker 环境变量中设置{' '}
          <code className="font-mono text-[var(--fg)]">AUTH_ENABLED=true</code> 并通过 HTTPS 反代访问。
        </div>
      </div>
    );
  }

  const tokens = tokensRes?.items ?? [];
  const sessions = sessionsRes?.items ?? [];
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-domain';

  return (
    <div className="rounded bg-[var(--card)] border border-[var(--border)] divide-y divide-[var(--border)]">
      {/* Header */}
      <div className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--success)] shrink-0" />
          <span className="font-semibold text-[var(--muted)]">安全与访问控制</span>
          <span className="px-1.5 py-0.5 rounded bg-[var(--success)]/15 text-[var(--success)] font-medium">
            已保护 · {authStatus.username}
          </span>
        </div>
        <button
          type="button"
          onClick={() => logoutMut.mutate()}
          disabled={logoutMut.isPending}
          className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--error)] hover:text-[var(--error)] flex items-center gap-1 font-medium cursor-pointer transition shrink-0"
        >
          <LogOut className="w-3 h-3" />
          退出登录
        </button>
      </div>

      {/* 1. API Tokens (MCP / Skill / External API) */}
      <div className="px-4 py-3.5 space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <div>
            <div className="font-medium flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-[var(--primary)]" />
              API Token（MCP / Skill / 外部接口）
            </div>
            <div className="text-[var(--muted)] mt-0.5">
              外网部署后，AI 客户端（Antigravity / Claude / Cursor）与 CLI 脚本需携带{' '}
              <code className="font-mono">Authorization: Bearer pd_...</code>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <input
            type="text"
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
            placeholder="名称，如 Antigravity MCP"
            className="sm:col-span-5 px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
          />
          <select
            value={tokenScope}
            onChange={(e) => setTokenScope(e.target.value as ApiTokenScope)}
            className="sm:col-span-3 px-2 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
          >
            <option value="mcp">MCP / Agent（推荐）</option>
            <option value="read">只读</option>
            <option value="admin">管理员接口</option>
          </select>
          <select
            value={tokenDays}
            onChange={(e) => setTokenDays(e.target.value)}
            className="sm:col-span-2 px-2 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
          >
            <option value="">永不过期</option>
            <option value="30">30 天</option>
            <option value="90">90 天</option>
            <option value="365">1 年</option>
          </select>
          <button
            type="button"
            disabled={!tokenName.trim() || createTokenMut.isPending}
            onClick={() => createTokenMut.mutate()}
            className="sm:col-span-2 px-2.5 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium flex items-center justify-center gap-1 hover:opacity-90 disabled:opacity-50 cursor-pointer transition"
          >
            <Plus className="w-3.5 h-3.5" />
            生成
          </button>
        </div>
        <div className="text-[11px] text-[var(--muted)]">{SCOPE_LABELS[tokenScope].desc}</div>

        {createdToken && (
          <div className="rounded border border-[var(--primary)]/40 bg-[var(--primary)]/5 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--primary)]">
                新 Token「{createdToken.name}」已生成（仅展示这一次，请立即复制保存）
              </span>
              <button
                type="button"
                onClick={() => setCreatedToken(null)}
                className="text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
              >
                关闭
              </button>
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] font-mono text-[11px] break-all select-all">
                {createdToken.token}
              </code>
              <button
                type="button"
                onClick={() => void copyText(createdToken.token, 'raw-token')}
                className="px-2.5 py-1.5 rounded border border-[var(--border)] bg-[var(--card)] hover:border-[var(--primary)] flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {copiedKey === 'raw-token' ? <Check className="w-3.5 h-3.5 text-[var(--success)]" /> : <Copy className="w-3.5 h-3.5" />}
                复制
              </button>
            </div>
            <div className="flex flex-wrap gap-2 pt-0.5">
              <button
                type="button"
                onClick={() =>
                  void copyText(
                    JSON.stringify(
                      {
                        mcpServers: {
                          partdesk: {
                            url: `${origin}/mcp`,
                            headers: { Authorization: `Bearer ${createdToken.token}` },
                          },
                        },
                      },
                      null,
                      2
                    ),
                    'mcp-json'
                  )
                }
                className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] text-[11px] cursor-pointer"
              >
                {copiedKey === 'mcp-json' ? '已复制 MCP 配置' : '复制 MCP JSON 配置'}
              </button>
              <button
                type="button"
                onClick={() =>
                  void copyText(
                    `export PARTDESK_URL="${origin}"\nexport PARTDESK_TOKEN="${createdToken.token}"`,
                    'cli-env'
                  )
                }
                className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] text-[11px] cursor-pointer"
              >
                {copiedKey === 'cli-env' ? '已复制环境变量' : '复制 Skill CLI 环境变量'}
              </button>
            </div>
          </div>
        )}

        {tokens.length === 0 ? (
          <div className="text-[var(--muted)] py-1">暂未创建 API Token</div>
        ) : (
          <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded bg-[var(--bg)]">
            {tokens.map((t) => (
              <div key={t.id} className="px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium truncate">{t.name}</span>
                    <code className="font-mono text-[11px] text-[var(--muted)]">{t.tokenPrefix}…</code>
                    <span className="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[10px]">
                      {SCOPE_LABELS[t.scope]?.label ?? t.scope}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--muted)] mt-0.5">
                    最近使用：{formatTime(t.lastUsedAt)}
                    {t.lastUsedIp ? ` (${t.lastUsedIp})` : ''}
                    {t.expiresAt ? ` · 到期 ${formatTime(t.expiresAt)}` : ' · 永不过期'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (confirm(`确认撤销 Token「${t.name}」？使用该 Token 的客户端将立即失效。`)) {
                      delTokenMut.mutate(t.id);
                    }
                  }}
                  className="p-1.5 rounded text-[var(--muted)] hover:text-[var(--error)] hover-surface cursor-pointer shrink-0"
                  title="撤销 Token"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. Two-Factor Authentication (TOTP) */}
      <div className="px-4 py-3.5 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="font-medium">两步验证（TOTP 2FA）</div>
            <div className="text-[var(--muted)] mt-0.5">
              绑定 Google Authenticator / 1Password / Apple 密码，公网登录需输入 6 位动态码
            </div>
          </div>
          {authStatus.totpEnabled ? (
            <div className="flex items-center gap-2 shrink-0">
              <span className="px-2 py-0.5 rounded bg-[var(--success)]/15 text-[var(--success)] font-medium">
                已开启
              </span>
              <button
                type="button"
                onClick={() => {
                  setShowDisableTotp((v) => !v);
                  setTotpPass('');
                  setTotpCode('');
                }}
                className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--error)] hover:text-[var(--error)] cursor-pointer"
              >
                {showDisableTotp ? '取消' : '关闭 2FA'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={startTotpMut.isPending}
              onClick={() => startTotpMut.mutate()}
              className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] font-medium cursor-pointer shrink-0"
            >
              {totpSetup ? '重新生成二维码' : '开启 2FA'}
            </button>
          )}
        </div>

        {totpSetup && !authStatus.totpEnabled && (
          <div className="rounded border border-[var(--border)] bg-[var(--bg)] p-3 flex flex-col sm:flex-row gap-4 items-start">
            <img
              src={totpSetup.qrDataUrl}
              alt="TOTP 二维码"
              className="w-36 h-36 rounded bg-white p-1.5 border border-[var(--border)] shrink-0"
            />
            <div className="flex-1 min-w-0 space-y-2.5 w-full">
              <div className="text-[var(--muted)]">
                1. 用验证器 App 扫描左侧二维码，或手动输入密钥：
              </div>
              <div className="flex items-center gap-2">
                <code className="px-2 py-1 rounded bg-[var(--card)] border border-[var(--border)] font-mono text-[11px] break-all select-all">
                  {totpSetup.secret}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText(totpSetup.secret, 'totp-secret')}
                  className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--card)] hover:border-[var(--primary)] cursor-pointer shrink-0"
                >
                  {copiedKey === 'totp-secret' ? '已复制' : '复制密钥'}
                </button>
              </div>
              <div className="text-[var(--muted)]">2. 输入当前管理员密码与 App 生成的 6 位验证码以激活：</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="password"
                  value={totpPass}
                  onChange={(e) => setTotpPass(e.target.value)}
                  placeholder="当前登录密码"
                  className="px-2.5 py-1.5 rounded bg-[var(--card)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="6 位验证码"
                  className="px-2.5 py-1.5 rounded bg-[var(--card)] border border-[var(--border)] font-mono focus:outline-none focus:border-[var(--primary)]"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!totpPass || totpCode.trim().length < 6 || enableTotpMut.isPending}
                  onClick={() => enableTotpMut.mutate()}
                  className="px-3 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {enableTotpMut.isPending ? '验证中...' : '确认开启 2FA'}
                </button>
                <button
                  type="button"
                  onClick={() => setTotpSetup(null)}
                  className="px-2.5 py-1.5 rounded border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                >
                  取消
                </button>
              </div>
            </div>
          </div>
        )}

        {recoveryCodes && (
          <div className="rounded border border-[var(--warning)]/40 bg-[var(--warning)]/10 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--warning)]">
                一次性紧急恢复码（仅显示一次，丢失手机时可用于登录）
              </span>
              <button
                type="button"
                onClick={() => void copyText(recoveryCodes.join('\n'), 'recovery')}
                className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--card)] cursor-pointer"
              >
                {copiedKey === 'recovery' ? '已复制' : '复制全部'}
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 font-mono text-[11px]">
              {recoveryCodes.map((c) => (
                <div
                  key={c}
                  className="px-2 py-1 rounded bg-[var(--card)] border border-[var(--border)] text-center select-all"
                >
                  {c}
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setRecoveryCodes(null)}
              className="text-[11px] text-[var(--muted)] hover:text-[var(--fg)] hover:underline cursor-pointer"
            >
              我已保存好恢复码，隐藏此区域
            </button>
          </div>
        )}

        {showDisableTotp && authStatus.totpEnabled && (
          <div className="rounded border border-[var(--border)] bg-[var(--bg)] p-3 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="password"
                value={totpPass}
                onChange={(e) => setTotpPass(e.target.value)}
                placeholder="当前登录密码"
                className="px-2.5 py-1.5 rounded bg-[var(--card)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
              />
              <input
                type="text"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="6 位验证码或恢复码"
                className="px-2.5 py-1.5 rounded bg-[var(--card)] border border-[var(--border)] font-mono focus:outline-none focus:border-[var(--primary)]"
              />
            </div>
            <button
              type="button"
              disabled={!totpPass || !totpCode.trim() || disableTotpMut.isPending}
              onClick={() => disableTotpMut.mutate()}
              className="px-3 py-1.5 rounded bg-[var(--error)] text-white font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              确认关闭 2FA
            </button>
          </div>
        )}
      </div>

      {/* 3. Change Password */}
      <div className="px-4 py-3.5 space-y-2.5 text-xs">
        <div className="font-medium">修改管理员密码</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input
            type="password"
            value={curPass}
            onChange={(e) => setCurPass(e.target.value)}
            placeholder="当前密码"
            className="px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
          />
          <input
            type="password"
            value={newPass}
            onChange={(e) => setNewPass(e.target.value)}
            placeholder="新密码（至少 8 位）"
            className="px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
          />
          <input
            type="password"
            value={confirmPass}
            onChange={(e) => setConfirmPass(e.target.value)}
            placeholder="确认新密码"
            className="px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)]"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--muted)]">修改后会自动注销其他已登录设备</span>
          <button
            type="button"
            disabled={!curPass || newPass.length < 8 || passMut.isPending}
            onClick={() => {
              if (newPass !== confirmPass) {
                onNotify('两次输入的新密码不一致', 'error');
                return;
              }
              passMut.mutate();
            }}
            className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] font-medium disabled:opacity-50 cursor-pointer"
          >
            {passMut.isPending ? '更新中...' : '更新密码'}
          </button>
        </div>
      </div>

      {/* 4. Active Sessions */}
      <div className="px-4 py-3.5 space-y-2.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium flex items-center gap-1.5">
            <Monitor className="w-3.5 h-3.5 text-[var(--muted)]" />
            活跃登录设备（{sessions.length}）
          </span>
          {sessions.length > 1 && (
            <button
              type="button"
              disabled={revokeOthersMut.isPending}
              onClick={() => revokeOthersMut.mutate()}
              className="text-[var(--error)] hover:underline cursor-pointer"
            >
              踢出其他全部设备
            </button>
          )}
        </div>
        {sessions.length > 0 && (
          <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded bg-[var(--bg)]">
            {sessions.map((s) => (
              <div key={s.id} className="px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium truncate">{summarizeUa(s.userAgent)}</span>
                    {s.isCurrent && (
                      <span className="px-1.5 py-0.5 rounded bg-[var(--primary)]/15 text-[var(--primary)] text-[10px] font-medium">
                        当前设备
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--muted)] mt-0.5">
                    IP: <span className="font-mono">{s.ip || '-'}</span> · 最近活跃{' '}
                    {formatTime(s.lastSeenAt)}
                  </div>
                </div>
                {!s.isCurrent && (
                  <button
                    type="button"
                    onClick={() => revokeSesMut.mutate(s.id)}
                    className="text-[var(--muted)] hover:text-[var(--error)] hover:underline cursor-pointer shrink-0"
                  >
                    踢出
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
