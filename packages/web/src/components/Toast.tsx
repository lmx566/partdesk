import { useEffect } from 'react';

export interface ToastState {
  message: string;
  tone?: 'success' | 'error';
}

export function Toast({ toast, onClear }: { toast: ToastState | null; onClear: () => void }) {
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(onClear, 2200);
    return () => clearTimeout(t);
  }, [toast, onClear]);

  if (!toast) return null;

  return (
    <div className="fixed bottom-16 lg:bottom-5 right-4 lg:right-5 z-50 px-3.5 py-2 rounded bg-[var(--card)] border border-[var(--primary)] shadow-lg text-xs font-medium flex items-center gap-2">
      <span
        className={`w-2 h-2 rounded-full ${
          toast.tone === 'error' ? 'bg-[var(--error)]' : 'bg-[var(--success)]'
        }`}
      />
      <span>{toast.message}</span>
    </div>
  );
}
