'use client';

import dynamic from 'next/dynamic';
import { useEffect } from 'react';
import { Button } from '@repo/ui';
import type { SeriesKind } from '@repo/chart-core';
import type { Interval } from '@repo/types';
import { symbolOf } from '@/lib/format';
import { useWorkspace } from '@/lib/store';
import { useLayoutSync } from '@/lib/use-layout-sync';
import { AccountMenu } from './account-menu';
import { DrawingToolbar } from './drawing-toolbar';
import { LayoutMenu } from './layout-menu';
import { IndicatorsMenu } from './indicators-menu';
import { StatusBar } from './status-bar';
import { SymbolSearch } from './symbol-search';
import { Watchlist } from './watchlist';

// Canvas charts are browser-only.
const ChartView = dynamic(() => import('./chart-view').then((m) => m.ChartView), { ssr: false });

const INTERVALS: Interval[] = ['1m', '5m', '15m', '1h', '4h', '1D', '1W', '1M'];
const KINDS: { kind: SeriesKind; label: string }[] = [
  { kind: 'candles', label: 'Candles' },
  { kind: 'bars', label: 'Bars' },
  { kind: 'line', label: 'Line' },
  { kind: 'area', label: 'Area' },
  { kind: 'heikin-ashi', label: 'Heikin Ashi' },
];

export function Workspace() {
  const {
    ticker,
    interval,
    seriesKind,
    theme,
    setInterval,
    setSeriesKind,
    toggleTheme,
    setSearchOpen,
  } = useWorkspace();

  useEffect(() => {
    void useWorkspace.persist.rehydrate();
  }, []);
  useLayoutSync();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="grid h-dvh grid-rows-[auto_1fr_auto]">
      <header className="flex items-center gap-1 border-b border-border bg-surface px-2 py-1">
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="mr-2 flex items-center gap-2 rounded-md px-2 py-1 font-mono text-sm font-semibold hover:bg-surface-raised"
          aria-label={`Symbol ${symbolOf(ticker)}, change symbol`}
        >
          {symbolOf(ticker)}
          <kbd className="rounded border border-border px-1 font-sans text-[10px] font-normal text-fg-muted">
            ⌘K
          </kbd>
        </button>
        <div role="group" aria-label="Interval" className="flex">
          {INTERVALS.map((i) => (
            <Button
              key={i}
              variant="ghost"
              aria-pressed={i === interval}
              className={i === interval ? 'bg-surface-raised text-fg' : ''}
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
              className={kind === seriesKind ? 'bg-surface-raised text-fg' : ''}
              onClick={() => setSeriesKind(kind)}
            >
              {label}
            </Button>
          ))}
        </div>
        <span className="mx-2 h-5 w-px bg-border" aria-hidden />
        <IndicatorsMenu />
        <div className="ml-auto flex items-center gap-2">
          <LayoutMenu />
          <Button variant="ghost" onClick={toggleTheme}>
            {theme === 'dark' ? 'Light' : 'Dark'} theme
          </Button>
          <AccountMenu />
        </div>
      </header>
      <div className="grid min-h-0 grid-cols-[auto_1fr_17rem]">
        <DrawingToolbar />
        <main className="min-h-0 min-w-0">
          <ChartView />
        </main>
        <Watchlist />
      </div>
      <StatusBar />
      <SymbolSearch />
    </div>
  );
}
