'use client';

import { useEffect, useRef, useState } from 'react';
import type { Interval } from '@repo/types';
import { INTERVAL_GROUPS, NO_SECONDS, secondsTicker } from '@/lib/intervals';
import { useWorkspace } from '@/lib/store';
import { UiIcon } from './ui-icons';

/**
 * All intervals as one compact dropdown. The toolbar's quick buttons cover the common
 * ones; this reaches the rest. When the active interval is not a quick button, the trigger
 * shows it so the current timeframe is always visible.
 */
export function IntervalMenu({ quick }: { quick: readonly Interval[] }) {
  const interval = useWorkspace((s) => s.interval);
  const setInterval = useWorkspace((s) => s.setInterval);
  const seconds = useWorkspace((s) => secondsTicker(s.ticker) !== null);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  const extra = !quick.includes(interval);
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label={extra ? `Interval ${interval}, all intervals` : 'All intervals'}
        title="All intervals"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md px-2 font-mono text-sm tabular-nums transition-colors duration-[var(--duration-ui)] ease-[var(--ease-out)] hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
          extra
            ? 'bg-surface-raised text-fg ring-1 ring-inset ring-border'
            : 'text-fg-muted hover:text-fg'
        }`}
      >
        {extra ? interval : null}
        <UiIcon name="chevron-down" size={12} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Intervals"
          className="absolute left-0 top-9 z-40 w-60 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto max-md:max-h-[75dvh] max-md:overflow-y-auto rounded-lg border border-border bg-surface p-2 shadow-menu"
        >
          {INTERVAL_GROUPS.map((g) => (
            <div key={g.label} role="group" aria-label={g.label} className="mb-1.5 last:mb-0">
              <p className="px-1 pb-1 text-2xs font-medium text-fg-muted">
                {g.label}
                {g.label === 'Seconds' && !seconds ? (
                  <span className="ml-1 font-normal">· not for this market</span>
                ) : null}
              </p>
              <div className="grid grid-cols-4 gap-1">
                {g.items.map((i) => (
                  <button
                    key={i}
                    type="button"
                    role="menuitemradio"
                    aria-checked={i === interval}
                    disabled={i === '1s' && !seconds}
                    title={i === '1s' && !seconds ? NO_SECONDS : undefined}
                    onClick={() => {
                      setInterval(i);
                      setOpen(false);
                    }}
                    className={`h-8 rounded-md disabled:pointer-events-none disabled:opacity-50 font-mono text-xs tabular-nums transition-colors duration-[var(--duration-ui)] ease-[var(--ease-out)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
                      i === interval
                        ? 'bg-surface-raised text-accent ring-1 ring-inset ring-accent'
                        : 'text-fg-muted hover:bg-surface-raised hover:text-fg'
                    }`}
                  >
                    {i}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
