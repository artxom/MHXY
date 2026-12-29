import { AlertCircle, CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';
import { useApp, type ToastLevel } from '@/store/AppContext';

const LEVEL_STYLES: Record<
  ToastLevel,
  { border: string; iconColor: string; bg: string }
> = {
  success: {
    border: 'border-emerald-500/40',
    iconColor: 'text-emerald-500 dark:text-emerald-400',
    bg: 'bg-emerald-500/5',
  },
  error: {
    border: 'border-red-500/40',
    iconColor: 'text-red-500 dark:text-red-400',
    bg: 'bg-red-500/5',
  },
  warning: {
    border: 'border-amber-500/40',
    iconColor: 'text-amber-500 dark:text-amber-400',
    bg: 'bg-amber-500/5',
  },
  info: {
    border: 'border-blue-500/40',
    iconColor: 'text-blue-500 dark:text-blue-400',
    bg: 'bg-blue-500/5',
  },
};

function ToastIcon({ level }: { level: ToastLevel }) {
  const cls = `h-4 w-4 shrink-0 mt-0.5 ${LEVEL_STYLES[level].iconColor}`;
  switch (level) {
    case 'success':
      return <CheckCircle2 className={cls} />;
    case 'error':
      return <AlertCircle className={cls} />;
    case 'warning':
      return <TriangleAlert className={cls} />;
    default:
      return <Info className={cls} />;
  }
}

export function ToastContainer() {
  const { toasts, dismissToast } = useApp();

  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none">
      {toasts.map((toast) => {
        const style = LEVEL_STYLES[toast.level];
        return (
          <div
            key={toast.id}
            className={`pointer-events-auto app-card ${style.border} ${style.bg} shadow-xl backdrop-blur-md px-3.5 py-2.5 flex items-start gap-2.5`}
          >
            <ToastIcon level={toast.level} />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium leading-snug">{toast.title}</div>
              {toast.detail && (
                <div className="text-xs app-muted mt-0.5 break-words line-clamp-3">
                  {toast.detail}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              className="app-muted hover:text-current p-0.5 rounded transition-colors"
              aria-label="关闭通知"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
