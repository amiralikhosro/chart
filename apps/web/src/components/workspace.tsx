'use client';

import dynamic from 'next/dynamic';
import { Button } from '@repo/ui';
import type { SeriesKind } from '@repo/chart-core';
import type { Interval } from '@repo/types';
import { useWorkspace } from '@/lib/store';
import { ApiStatus } from './api-status';

// Canvas charts are browser-only.
const ChartView = dynamic(() => import('./chart-view').then((m) => m.ChartView), { ssr: false });

const INTERVALS: Interval[] = ['1m', '5m', '15m', '1h', '4h', '1D', '1W'];
const KINDS: { kind: SeriesKind; label: string }[] = [
  { kind: 'candles', label: 'Candles' },
  { kind: 'bars', label: 'Bars' },
  { kind: 'line', label: 'Line' },
  { kind: 'area', label: 'Area' },
];

export function Workspace() {
  const { ticker, interval, seriesKind, theme, setInterval, setSeriesKind, toggleTheme } =
    useWorkspace();

  return (
    <div className="grid h-dvh grid-rows-[auto_1fr]">
      <header className="flex items-center gap-1 border-b border-border bg-surface px-2 py-1">
        <span className="mr-3 px-2 font-mono text-sm font-semibold">{ticker}</span>
        <div role="group" aria-label="Interval" className="flex">
          {INTERVALS.map((i) => (
            <Button
              key={i}
              variant="ghost"
              aria-pressed={i === interval}
              className={i === interval ? 'text-fg' : ''}
              onClick={() => setInterval(i)}
            >
              {i}
            </Button>
          ))}
        </div>
        <span className="mx-2 h-5 w-px bg-border" aria-hidden />
        <div role="group" aria-label="Chart type" className="flex">
          {KINDS.map(({ kind, label }) => (
            <Button
              key={kind}
              variant="ghost"
              aria-pressed={kind === seriesKind}
              className={kind === seriesKind ? 'text-fg' : ''}
              onClick={() => setSeriesKind(kind)}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-3">
          <ApiStatus />
          <Button variant="ghost" onClick={toggleTheme}>
            {theme === 'dark' ? 'Light' : 'Dark'} theme
          </Button>
        </div>
      </header>
      <main className="min-h-0">
        <ChartView />
      </main>
    </div>
  );
}
