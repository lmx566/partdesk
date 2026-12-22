import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck, KeyRound, Eye, EyeOff } from 'lucide-react';
import { api } from '../api/client';
import { BrandMark } from './BrandMark';

interface AuthGatePageProps {
  initialized: boolean;
  onAuthenticated: () => void;
}

export function AuthGatePage({ initialized, onAuthenticated }: AuthGatePageProps) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [requiresTotp, setRequiresTotp] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (!initialized) {
      if (username.trim().length < 2) {
        setError('用户名至少 2 个字符');
        return;
      }
      if (password.length < 8) {
        setError('密码至少 8 位，建议包含字母与数字');
        return;
      }
      if (password !== confirmPassword) {
        setError('两次输入的密码不一致');
        return;
      }
      setLoading(true);
      try {
        await api.setupAdmin({ username: username.trim(), password });
        onAuthenticated();
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!username.trim() || !password) {
      setError('请输入用户名和密码');
      return;
    }
    if (requiresTotp && !totpCode.trim()) {
      setError('请输入 6 位二步验证码或恢复码');
      return;
    }

    setLoading(true);
    try {
      const res = await api.login({
        username: username.trim(),
        password,
        totpCode: requiresTotp ? totpCode.trim() : undefined,
        rememberMe,
      });
      if (res.requiresTotp) {
        setRequiresTotp(true);
        return;
      }
      if (res.authenticated) {
        onAuthenticated();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded bg-[var(--card)] border border-[var(--border)] p-6 space-y-5">
        <div className="flex items-center gap-2.5">
          <BrandMark className="w-8 h-8 shrink-0" />
          <div className="min-w-0">
            <h1 className="text-base font-semibold tracking-tight leading-tight">PartDesk</h1>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              {initialized
                ? requiresTotp
                  ? '两步验证（2FA）'
                  : '请登录以访问元器件库'
                : '首次启用安全认证 · 创建管理员账号'}
            </p>
          </div>
        </div>

        {!initialized && (
          <div className="rounded bg-[var(--bg)] border border-[var(--border)] px-3 py-2 text-xs text-[var(--muted)] leading-relaxed flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-[var(--primary)] shrink-0 mt-0.5" />
            <span>
              公网认证已启用。创建管理员账号后，所有 Web 界面、附件、BOM、RTSP 与 MCP 接口均需认证访问。
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {!requiresTotp ? (
            <>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-[var(--muted)]">管理员用户名</label>
                <input
                  type="text"
                  autoComplete="username"
                  autoFocus
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="w-full px-3 py-2 rounded bg-[var(--bg)] border border-[var(--border)] text-sm focus:outline-none focus:border-[var(--primary)]"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-[var(--muted)]">
                  {initialized ? '密码' : '管理员密码（至少 8 位）'}
                </label>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    autoComplete={initialized ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={initialized ? '输入密码' : '至少 8 位强密码'}
                    className="w-full px-3 py-2 pr-9 rounded bg-[var(--bg)] border border-[var(--border)] text-sm focus:outline-none focus:border-[var(--primary)]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                    tabIndex={-1}
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {!initialized && (
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[var(--muted)]">确认密码</label>
                  <input
                    type={showPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="再次输入密码"
                    className="w-full px-3 py-2 rounded bg-[var(--bg)] border border-[var(--border)] text-sm focus:outline-none focus:border-[var(--primary)]"
                  />
                </div>
              )}

              {initialized && (
                <label className="flex items-center gap-2 text-xs text-[var(--muted)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="rounded border-[var(--border)]"
                  />
                  <span>30 天保持登录（HttpOnly 安全会话）</span>
                </label>
              )}
            </>
          ) : (
            <div className="space-y-2">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-[var(--muted)]">
                  验证器 6 位动态码（或 8 位恢复码）
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="000000 或 XXXX-XXXX"
                    className="w-full pl-9 pr-3 py-2 rounded bg-[var(--bg)] border border-[var(--border)] text-sm font-mono tracking-wider focus:outline-none focus:border-[var(--primary)]"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRequiresTotp(false);
                  setTotpCode('');
                  setError('');
                }}
                className="text-xs text-[var(--muted)] hover:text-[var(--fg)] hover:underline cursor-pointer"
              >
                ← 返回修改账号密码
              </button>
            </div>
          )}

          {error && (
            <div className="rounded bg-[var(--error)]/10 border border-[var(--error)]/30 text-[var(--error)] px-3 py-2 text-xs">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium flex items-center justify-center gap-1.5 hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>
              {loading
                ? '提交中...'
                : !initialized
                  ? '创建管理员并进入系统'
                  : requiresTotp
                    ? '验证并登录'
                    : '登录'}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}
