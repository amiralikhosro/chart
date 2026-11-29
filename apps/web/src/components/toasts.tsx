'use client';

import { useToasts } from '@/lib/toasts';

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-10 right-4 z-[60] flex w-80 flex-col gap-2"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.tone === 'alert' ? 'alert' : 'status'}
          className={`pointer-events-auto rounded-lg border bg-surface p-3 shadow-2xl ${
            t.tone === 'alert'
              ? 'border-accent'
              : t.tone === 'error'
                ? 'border-down'
                : 'border-border'
          }`}
        >
          <div className="flex items-start gap-2">
            <p className="flex-1 text-sm font-semibold">{t.title}</p>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => dismiss(t.id)}
              className="text-fg-muted hover:text-fg"
            >
              ×
            </button>
          </div>
          {t.body && <p className="mt-0.5 text-sm text-fg-muted">{t.body}</p>}
        </div>
      ))}
    </div>
  );
}
