'use client';

import { useEffect, useRef, useState } from 'react';
import type { SeriesKind } from '@repo/chart-core';
import { useWorkspace } from '@/lib/store';

export const CHART_TYPES: { kind: SeriesKind; label: string }[] = [
  { kind: 'candles', label: 'Candles' },
  { kind: 'heikin-ashi', label: 'Heikin Ashi' },
  { kind: 'bars', label: 'Bars' },
  { kind: 'line', label: 'Line' },
  { kind: 'area', label: 'Area' },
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
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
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
        <span className="text-[10px]">▾</span>
      </button>
      {open && (
        <ul
          role="menu"
          aria-label="Chart type"
          className="absolute left-0 top-9 z-40 w-44 rounded-lg border border-border bg-surface py-1 shadow-2xl"
        >
          {CHART_TYPES.map((t) => (
            <li key={t.kind}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={t.kind === seriesKind}
                onClick={() => {
                  setSeriesKind(t.kind);
                  setOpen(false);
                }}
                className={`w-full px-3 py-1.5 text-left text-sm hover:bg-surface-raised ${t.kind === seriesKind ? 'text-accent' : ''}`}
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
