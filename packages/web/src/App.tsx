import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Box,
  FileCheck2,
  Grid2x2,
  LogOut,
  Moon,
  Plus,
  Settings,
  ShoppingCart,
  Sun,
} from 'lucide-react';
import { api } from './api/client';
import { InventoryPage } from './pages/InventoryPage';
import { StoragePage } from './pages/StoragePage';
import { BomPage } from './pages/BomPage';
import { RestockPage } from './pages/RestockPage';
import { SettingsPage } from './pages/SettingsPage';
import { QuickAddModal, type QuickAddTab } from './components/QuickAddModal';
import { PartDetailDrawer } from './components/PartDetailDrawer';
import { LabelPrintModal } from './components/LabelPrintModal';
import { RemoteSolderPage } from './components/RemoteSolderPage';
import { AuthGatePage } from './components/AuthGatePage';
import { BrandMark } from './components/BrandMark';
import { Toast, type ToastState } from './components/Toast';
import type { PartDTO } from '@partdesk/shared';

type NavTab = 'inventory' | 'storage' | 'bom' | 'restock' | 'settings';

export function App() {
  const qc = useQueryClient();
  const [remoteSolderProjectId, setRemoteSolderProjectId] = useState<string | null>(() => {
    const p = new URLSearchParams(window.location.search).get('remoteSolder');
    return p?.trim() || null;
  });
  const [tab, setTab] = useState<NavTab>('inventory');
  const [systemDark, setSystemDark] = useState<boolean>(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  );

  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddTab, setQuickAddTab] = useState<QuickAddTab>('scan');
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [printState, setPrintState] = useState<{ parts: PartDTO[]; title?: string } | null>(null);
  const [storageTarget, setStorageTarget] = useState<{
    containerId: string | null;
    slot: string;
  }>({ containerId: null, slot: 'A1' });
  const [focusSearchSignal, setFocusSearchSignal] = useState(0);
  const [toast, setToast] = useState<ToastState | null>(null);

  const {
    data: authStatus,
    isLoading: authLoading,
    refetch: refetchAuth,
  } = useQuery({
    queryKey: ['auth-status'],
    queryFn: () => api.getAuthStatus(),
    staleTime: 0,
    retry: false,
  });

  const isAuthed = Boolean(authStatus && (!authStatus.authEnabled || authStatus.authenticated));

  useEffect(() => {
    const onUnauthorized = () => {
      qc.clear();
      void refetchAuth();
    };
    window.addEventListener('partdesk:unauthorized', onUnauthorized);
    return () => window.removeEventListener('partdesk:unauthorized', onUnauthorized);
  }, [qc, refetchAuth]);

  const { data: settingsRes } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.getSettings(),
    enabled: isAuthed,
  });
  const settings = settingsRes?.settings;

  const logoutMut = useMutation({
    mutationFn: () => api.logout(),
    onSuccess: () => {
      qc.clear();
      void refetchAuth();
    },
  });

  const themeMut = useMutation({
    mutationFn: (theme: 'light' | 'dark') => api.updateSettings({ theme }),
    onSuccess: (next) => qc.setQueryData(['settings'], next),
  });

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const themeSetting = settings?.theme ?? 'system';
  const isDark = themeSetting === 'dark' || (themeSetting === 'system' && systemDark);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  // Global Cmd/Ctrl + K -> focus Inventory search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setTab('inventory');
        setFocusSearchSignal((s) => s + 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const { data: stats } = useQuery({
    queryKey: ['stats'],
    queryFn: () => api.getStats(),
    enabled: isAuthed,
  });

  const { data: containersRes } = useQuery({
    queryKey: ['containers'],
    queryFn: () => api.listContainers(),
    enabled: isAuthed,
  });
  const containers = containersRes?.items ?? [];

  const notify = (message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
  };

  if (authLoading || !authStatus) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex items-center justify-center text-xs text-[var(--muted)]">
        正在检查安全会话...
      </div>
    );
  }

  if (authStatus.authEnabled && !authStatus.authenticated) {
    return (
      <AuthGatePage
        initialized={authStatus.initialized}
        onAuthenticated={() => {
          qc.clear();
          void refetchAuth();
        }}
      />
    );
  }

  const navItems: Array<{
    id: NavTab;
    label: string;
    mobileLabel: string;
    icon: typeof Box;
    badge?: number;
  }> = [
    { id: 'inventory', label: '元件库', mobileLabel: '元件', icon: Box, badge: stats?.totalParts ?? 0 },
    { id: 'storage', label: '收纳盒', mobileLabel: '收纳', icon: Grid2x2, badge: stats?.unsortedParts ?? 0 },
    { id: 'bom', label: 'BOM 项目', mobileLabel: 'BOM', icon: FileCheck2, badge: stats?.activeBomProjects ?? 0 },
    { id: 'restock', label: '补货清单', mobileLabel: '补货', icon: ShoppingCart, badge: stats?.restockCount ?? 0 },
    { id: 'settings', label: '设置', mobileLabel: '设置', icon: Settings },
  ];

  if (remoteSolderProjectId) {
    return (
      <>
        <RemoteSolderPage
          projectId={remoteSolderProjectId}
          onExit={() => {
            setRemoteSolderProjectId(null);
            const url = new URL(window.location.href);
            url.searchParams.delete('remoteSolder');
            window.history.replaceState({}, '', url.toString());
            setTab('bom');
          }}
          onNotify={notify}
        />
        <Toast toast={toast} onClear={() => setToast(null)} />
      </>
    );
  }

  return (
    <div className="flex flex-col lg:flex-row min-h-screen bg-[var(--bg)] text-[var(--fg)]">
      {/* Sidebar (Desktop: viewport-sticky) / Compact Sticky Header (Mobile) */}
      <aside className="sticky top-0 z-30 lg:h-screen lg:w-52 lg:overflow-y-auto shrink-0 bg-[var(--sidebar)] border-b lg:border-b-0 lg:border-r border-[var(--border)] flex flex-col">
        <div className="px-3.5 py-2.5 lg:py-3 flex items-center justify-between lg:flex-col lg:items-stretch gap-2.5">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <BrandMark className="w-6 h-6 shrink-0" />
              <span className="font-semibold text-[15px] tracking-tight truncate">PartDesk</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 lg:w-full">
            <button
              onClick={() => themeMut.mutate(isDark ? 'light' : 'dark')}
              className="p-2 rounded hover-surface text-[var(--muted)] cursor-pointer lg:hidden"
              title="切换主题"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              onClick={() => {
                setQuickAddTab('scan');
                setQuickAddOpen(true);
              }}
              className="lg:w-full px-3 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium flex items-center justify-center gap-1.5 hover:opacity-90 transition cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>入库</span>
            </button>
          </div>
        </div>

        <nav className="hidden lg:flex lg:flex-col px-2 py-1 gap-0.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex items-center justify-between gap-2 px-3 py-2 rounded text-xs font-medium transition cursor-pointer ${
                  active
                    ? 'tint-primary'
                    : 'text-[var(--muted)] hover-surface hover:text-[var(--fg)]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Icon className="w-4 h-4" />
                  {item.label}
                </span>
                {item.badge !== undefined && (
                  <span className="font-mono text-xs tabular-nums opacity-70 min-w-[1.5rem] text-right">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Minimal Footer */}
        <div className="hidden lg:block mt-auto px-3.5 py-3 border-t border-[var(--border)] text-xs text-[var(--muted)] space-y-2.5">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span>库存估值</span>
              <span className="font-mono text-[var(--fg)] tabular-nums">
                ¥{(stats?.totalValue ?? 0).toFixed(2)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>已归位</span>
              <span className="font-mono text-[var(--fg)] tabular-nums">
                {stats?.organizedPct ?? 100}%
              </span>
            </div>
          </div>
          <div className="pt-1.5 border-t border-[var(--border)] space-y-0.5">
            <button
              onClick={() => themeMut.mutate(isDark ? 'light' : 'dark')}
              className="w-full flex items-center justify-between py-1 rounded hover-surface hover:text-[var(--fg)] cursor-pointer transition"
              title="切换主题"
            >
              <span>{isDark ? '深色模式' : '浅色模式'}</span>
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            {authStatus.authEnabled && authStatus.authenticated && (
              <button
                onClick={() => logoutMut.mutate()}
                disabled={logoutMut.isPending}
                className="w-full flex items-center justify-between py-1 rounded hover-surface hover:text-[var(--error)] cursor-pointer transition"
                title="退出登录"
              >
                <span>退出登录</span>
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 pb-16 lg:pb-0">
        {tab === 'inventory' && (
          <InventoryPage
            defaultMode={settings?.defaultInventoryView ?? 'table'}
            aiEnabled={Boolean(settings?.aiEnabled)}
            containers={containers}
            onSelectPart={(id) => setSelectedPartId(id)}
            onPrintLabels={(parts, title) => setPrintState({ parts, title })}
            onNotify={notify}
            focusSearchSignal={focusSearchSignal}
          />
        )}
        {tab === 'storage' && (
          <StoragePage
            containers={containers}
            initialContainerId={storageTarget.containerId}
            initialSlot={storageTarget.slot}
            onSelectPart={(id) => setSelectedPartId(id)}
            onPrintLabels={(parts, title) => setPrintState({ parts, title })}
            onNotify={notify}
          />
        )}
        {tab === 'bom' && <BomPage onNotify={notify} />}
        {tab === 'restock' && (
          <RestockPage onSelectPart={(id) => setSelectedPartId(id)} onNotify={notify} />
        )}
        {tab === 'settings' && (
          <SettingsPage
            containers={containers}
            authStatus={authStatus}
            onLoggedOut={() => {
              qc.clear();
              void refetchAuth();
            }}
            onNotify={notify}
          />
        )}
      </main>

      {/* Modals & Drawers */}
      <QuickAddModal
        open={quickAddOpen}
        initialTab={quickAddTab}
        containers={containers}
        settings={settings}
        onOpenPart={(id) => setSelectedPartId(id)}
        onOpenSettings={() => setTab('settings')}
        onClose={() => setQuickAddOpen(false)}
        onNotify={notify}
      />

      <PartDetailDrawer
        partId={selectedPartId}
        containers={containers}
        onClose={() => setSelectedPartId(null)}
        onJumpStorage={(containerId, slot) => {
          setStorageTarget({ containerId, slot });
          setTab('storage');
        }}
        onPrintLabel={(part) => setPrintState({ parts: [part], title: part.name })}
        onNotify={notify}
      />

      {printState && (
        <LabelPrintModal
          parts={printState.parts}
          title={printState.title}
          onClose={() => setPrintState(null)}
        />
      )}

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="移动端主导航"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[var(--card)] border-t border-[var(--border)] pb-safe grid grid-cols-5"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`relative flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium cursor-pointer transition ${
                active ? 'text-[var(--primary)]' : 'text-[var(--muted)]'
              }`}
            >
              {active && (
                <span className="absolute top-0 inset-x-3 h-0.5 bg-[var(--primary)]" />
              )}
              <span className="relative">
                <Icon className="w-4 h-4" />
                {item.id === 'restock' && (item.badge ?? 0) > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-[var(--error)] text-white text-[9px] font-mono leading-[14px] text-center">
                    {item.badge! > 99 ? '99+' : item.badge}
                  </span>
                )}
              </span>
              <span>{item.mobileLabel}</span>
            </button>
          );
        })}
      </nav>

      <Toast toast={toast} onClear={() => setToast(null)} />
    </div>
  );
}
