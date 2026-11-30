'use client';

import { useEffect, useRef, useState } from 'react';
import type { SeriesKind } from '@repo/chart-core';
import { useWorkspace } from '@/lib/store';
import { UiIcon } from './ui-icons';

export const CHART_TYPES: { kind: SeriesKind; label: string }[] = [
  { kind: 'candles', label: 'Candles' },
  { kind: 'hollow-candles', label: 'Hollow candles' },
  { kind: 'heikin-ashi', label: 'Heikin Ashi' },
  { kind: 'bars', label: 'Bars' },
  { kind: 'columns', label: 'Columns' },
  { kind: 'line', label: 'Line' },
  { kind: 'line-markers', label: 'Line with markers' },
  { kind: 'step-line', label: 'Step line' },
  { kind: 'area', label: 'Area' },
  { kind: 'baseline', label: 'Baseline' },
  // Time-independent: bricks from the Rust engine (box size: ATR(14), see lib/bricks).
  { kind: 'renko', label: 'Renko' },
  { kind: 'line-break', label: 'Line break' },
  { kind: 'kagi', label: 'Kagi' },
  { kind: 'pnf', label: 'Point & figure' },
  { kind: 'range', label: 'Range' },
];

/** Chart type of the active chart, as one compact dropdown. */
export function ChartTypeMenu() {
  const seriesKind = useWorkspace((s) => s.seriesKind);
  const setSeriesKind = useWorkspace((s) => s.setSeriesKind);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    // Escape closes it too, wherever focus is.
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

  const current = CHART_TYPES.find((t) => t.kind === seriesKind)!;
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label={`Chart type: ${current.label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md px-2 text-sm text-fg-muted hover:bg-surface-raised hover:text-fg"
      >
        {current.label}
        <UiIcon name="chevron-down" size={12} />
      </button>
      {open && (
        <ul
          role="menu"
          aria-label="Chart type"
          className="absolute left-0 top-9 z-40 w-44 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto max-md:max-h-[75dvh] max-md:overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-menu"
        >
          {CHART_TYPES.map((t) => (
            <li
              key={t.kind}
              className={t.kind === 'renko' ? 'mt-1 border-t border-border pt-1' : ''}
            >
              <button
                type="button"
                role="menuitemradio"
                aria-checked={t.kind === seriesKind}
                onClick={() => {
                  setSeriesKind(t.kind);
                  setOpen(false);
                }}
                className={`w-full px-3 py-2 text-left text-sm hover:bg-surface-raised ${t.kind === seriesKind ? 'text-accent' : ''}`}
              >
                {t.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
