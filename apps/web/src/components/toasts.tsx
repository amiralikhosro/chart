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
          className={`pointer-events-auto rounded-lg border bg-surface p-3 shadow-menu ${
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
              className="grid size-8 shrink-0 place-items-center rounded-md text-fg-muted transition-colors hover:bg-surface-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                <path
                  d="M3 3l6 6M9 3l-6 6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
          {t.body && <p className="mt-0.5 text-sm text-fg-muted">{t.body}</p>}
        </div>
      ))}
    </div>
  );
}
