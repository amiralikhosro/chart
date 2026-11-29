'use client';

import { useEffect, useRef, useState } from 'react';
import type { Grid, SyncOptions } from '@repo/types';
import { useWorkspace } from '@/lib/store';

const GRIDS: { grid: Grid; label: string; cells: [number, number][] }[] = [
  { grid: '1', label: 'Single chart', cells: [[0, 0]] },
  {
    grid: '1x2',
    label: 'Two charts side by side',
    cells: [
      [0, 0],
      [1, 0],
    ],
  },
  {
    grid: '2x1',
    label: 'Two charts stacked',
    cells: [
      [0, 0],
      [0, 1],
    ],
  },
  { grid: '1x3', label: 'Three charts side by side', cells: cells(3, 1) },
  { grid: '3x1', label: 'Three charts stacked', cells: cells(1, 3) },
  { grid: '2x2', label: 'Four charts', cells: cells(2, 2) },
  { grid: '2x3', label: 'Six charts', cells: cells(3, 2) },
  { grid: '4x2', label: 'Eight charts', cells: cells(4, 2) },
];

function cells(cols: number, rows: number): [number, number][] {
  return Array.from({ length: cols * rows }, (_, i) => [i % cols, Math.floor(i / cols)]);
}

const SYNCS: { key: keyof SyncOptions; label: string }[] = [
  { key: 'symbol', label: 'Symbol' },
  { key: 'interval', label: 'Interval' },
  { key: 'crosshair', label: 'Crosshair' },
  { key: 'time', label: 'Time (scroll & zoom)' },
];

function GridIcon({ grid }: { grid: Grid }) {
  const g = GRIDS.find((x) => x.grid === grid)!;
  const cols = Math.max(...g.cells.map(([x]) => x)) + 1;
  const rows = Math.max(...g.cells.map(([, y]) => y)) + 1;
  const w = 16 / cols;
  const h = 12 / rows;
  return (
    <svg width="18" height="14" viewBox="-1 -1 18 14" aria-hidden>
      {g.cells.map(([x, y]) => (
        <rect
          key={`${x}${y}`}
          x={x * w}
          y={y * h}
          width={w - 1.5}
          height={h - 1.5}
          rx="1"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
        />
      ))}
    </svg>
  );
}

/** Chart grid (1, 2 or 4 charts) and what the charts keep in sync. */
export function LayoutGridMenu() {
  const grid = useWorkspace((s) => s.grid);
  const sync = useWorkspace((s) => s.sync);
  const setGrid = useWorkspace((s) => s.setGrid);
  const setSync = useWorkspace((s) => s.setSync);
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

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label="Chart layout"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-fg-muted hover:bg-surface-raised hover:text-fg"
      >
        <GridIcon grid={grid} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Chart layout"
          className="absolute left-0 top-9 z-40 w-60 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto max-md:max-h-[75dvh] max-md:overflow-y-auto rounded-lg border border-border bg-surface p-2 shadow-2xl"
        >
          <div role="group" aria-label="Grid" className="mb-2 grid grid-cols-4 gap-1">
            {GRIDS.map((g) => (
              <button
                key={g.grid}
                type="button"
                aria-label={g.label}
                aria-pressed={grid === g.grid}
                onClick={() => setGrid(g.grid)}
                className={`grid h-9 place-items-center rounded-md ${
                  grid === g.grid
                    ? 'bg-surface-raised text-accent'
                    : 'text-fg-muted hover:bg-surface-raised hover:text-fg'
                }`}
              >
                <GridIcon grid={g.grid} />
              </button>
            ))}
          </div>
          <p className="px-1 pb-1 text-[11px] uppercase tracking-wide text-fg-muted">
            Sync between charts
          </p>
          {SYNCS.map(({ key, label }) => (
            <label
              key={key}
              className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface-raised"
            >
              <input
                type="checkbox"
                checked={sync[key]}
                onChange={(e) => setSync({ [key]: e.target.checked })}
                className="accent-accent"
              />
              {label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
