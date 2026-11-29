'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@repo/ui';
import type { ToolId } from '@repo/chart-core';
import type { Interval } from '@repo/types';
import { exchangeOf, symbolOf } from '@/lib/format';
import { DrawingSettings } from './drawing-settings';
import { ProviderSwitcher } from './provider-switcher';
import { useWorkspace } from '@/lib/store';
import { useLayoutSync } from '@/lib/use-layout-sync';
import { layoutSync } from '@/lib/layout-sync';
import { useScriptEditor } from '@/lib/script-editor-state';
import { ScriptEditor } from './script-editor';
import { useAlertStream } from '@/lib/use-alerts';
import { usePaperStream } from '@/lib/use-paper';
import { AlertDialog } from './alert-dialog';
import { SidePanel } from './side-panel';
import { Toasts } from './toasts';
import { AccountMenu } from './account-menu';
import { ChartTypeMenu } from './chart-type-menu';
import { ScaleMenu } from './scale-menu';
import { SnapshotButton } from './snapshot-button';
import { DrawingToolbar } from './drawing-toolbar';
import { LayoutGridMenu } from './layout-grid-menu';
import { LayoutMenu } from './layout-menu';
import { IndicatorsMenu } from './indicators-menu';
import { StatusBar } from './status-bar';
import { SiteNav } from './site-nav';
import { SymbolSearch } from './symbol-search';

// Canvas charts are browser-only.
const ChartView = dynamic(() => import('./chart-view').then((m) => m.ChartView), { ssr: false });

const INTERVALS: Interval[] = ['1m', '5m', '15m', '1h', '4h', '1D', '1W', '1M'];

export function Workspace() {
  // Selectors: re-render on these fields only, not on every drag/tick in the store.
  const ticker = useWorkspace((s) => s.ticker);
  const interval = useWorkspace((s) => s.interval);
  const [panelOpen, setPanelOpen] = useState(false);
  const drawingSettings = useWorkspace((s) => s.drawingSettings);
  const setDrawingSettings = useWorkspace((s) => s.setDrawingSettings);
  const theme = useWorkspace((s) => s.theme);
  const setInterval = useWorkspace((s) => s.setInterval);
  const toggleTheme = useWorkspace((s) => s.toggleTheme);
  const setSearchOpen = useWorkspace((s) => s.setSearchOpen);

  useEffect(() => {
    void Promise.resolve(useWorkspace.persist.rehydrate()).then(openLinkedSymbol);
    void useScriptEditor.persist.rehydrate();
  }, []);
  const editorOpen = useScriptEditor((s) => s.open);

  // One keyboard handler for the workspace, acting on the active chart (not one per chart).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const s = useWorkspace.getState();
      const chart = s.chart;
      if (!chart) return;
      // Alt+letter picks a drawing tool (e.code: Alt changes e.key on macOS).
      if (e.altKey && !e.ctrlKey && !e.metaKey && SHORTCUTS[e.code]) {
        e.preventDefault();
        s.setActiveTool(SHORTCUTS[e.code]!);
        return;
      }
      if (e.key === 'Escape') {
        chart.cancelDrawing();
        s.setActiveTool(null);
        s.setReplayPick(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && chart.selectedDrawing()) {
        e.preventDefault();
        chart.deleteDrawing(chart.selectedDrawing()!);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useLayoutSync();
  useAlertStream();
  usePaperStream();
  const panelTab = useScriptEditor((s) => s.tab);
  const alertDraft = useWorkspace((s) => s.alertDraft);
  const setAlertDraft = useWorkspace((s) => s.setAlertDraft);
  const replayPicking = useWorkspace((s) => s.replayPick !== null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto]">
      {/* Phones: one row that scrolls sideways instead of wrapping over the chart. */}
      <header className="flex min-w-0 flex-nowrap items-center gap-1 overflow-x-auto border-b border-border bg-surface px-2 py-1 md:flex-wrap md:overflow-visible">
        <SiteNav className="mr-1 border-r border-border pr-2" />
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="flex min-w-[9.5rem] items-center justify-between gap-2 rounded-md px-2 py-1 font-mono text-sm font-semibold hover:bg-surface-raised"
          aria-label={`Symbol ${symbolOf(ticker)} on ${exchangeOf(ticker)}, change symbol`}
        >
          {symbolOf(ticker)}
          <kbd className="rounded border border-border px-1 font-sans text-[10px] font-normal text-fg-muted">
            ⌘K
          </kbd>
        </button>
        <ProviderSwitcher />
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
        <ChartTypeMenu />
        <ScaleMenu />
        <span className="mx-2 h-5 w-px bg-border" aria-hidden />
        <IndicatorsMenu />
        <LayoutGridMenu />
        <Button
          variant="ghost"
          onClick={() => useWorkspace.getState().setSearchOpen(true, 'compare')}
        >
          Compare
        </Button>
        <Button
          variant="ghost"
          aria-pressed={replayPicking}
          onClick={() => {
            const s = useWorkspace.getState();
            s.setReplayPick(s.replayPick ? null : s.activeChart);
          }}
        >
          Replay
        </Button>
        <Button
          variant="ghost"
          aria-pressed={editorOpen && panelTab !== 'trading'}
          onClick={() => {
            const s = useScriptEditor.getState();
            if (editorOpen && s.tab !== 'trading') s.setOpen(false);
            else s.setTab('editor');
          }}
        >
          Script
        </Button>
        <Button
          variant="ghost"
          aria-pressed={editorOpen && panelTab === 'trading'}
          onClick={() => {
            const s = useScriptEditor.getState();
            if (editorOpen && s.tab === 'trading') s.setOpen(false);
            else s.setTab('trading');
          }}
        >
          Trade
        </Button>
        <Button variant="ghost" onClick={() => setAlertDraft({ ticker })} aria-label="Create alert">
          Alert
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <SnapshotButton />
          <LayoutMenu />
          <Button
            variant="ghost"
            onClick={toggleTheme}
            aria-label={`${theme === 'dark' ? 'Light' : 'Dark'} theme`}
            title={`${theme === 'dark' ? 'Light' : 'Dark'} theme`}
          >
            <span aria-hidden>{theme === 'dark' ? '☀' : '☾'}</span>
          </Button>
          <AccountMenu />
        </div>
        {/* Pinned to the header's edge on phones, where the header scrolls sideways. */}
        <div className="sticky right-0 bg-surface pl-1 md:hidden">
          <Button
            variant="ghost"
            className="whitespace-nowrap"
            aria-expanded={panelOpen}
            aria-controls="side-panel"
            onClick={() => setPanelOpen((o) => !o)}
          >
            {panelOpen ? 'Close panel' : 'Panel'}
          </Button>
        </div>
      </header>
      <div className="relative grid min-h-0 grid-cols-[auto_1fr] md:grid-cols-[auto_1fr_17rem]">
        <DrawingToolbar />
        <main
          className={`grid min-h-0 min-w-0 ${editorOpen ? 'grid-rows-[1fr_minmax(14rem,38%)]' : 'grid-rows-1'}`}
        >
          <div className="min-h-0">
            <ChartGrid />
          </div>
          {editorOpen && <ScriptEditor />}
        </main>
        {/* Phones: the side panel is a drawer over the chart, opened from the header. */}
        <div
          id="side-panel"
          className={`min-h-0 flex-col ${
            panelOpen
              ? 'absolute inset-y-0 right-0 z-30 flex w-[min(20rem,90vw)] shadow-2xl md:static md:w-auto md:shadow-none'
              : 'hidden md:flex'
          }`}
        >
          <SidePanel />
        </div>
      </div>
      <StatusBar />
      <SymbolSearch />
      <Toasts />
      {drawingSettings && (
        <DrawingSettings id={drawingSettings} onClose={() => setDrawingSettings(null)} />
      )}
      {alertDraft && (
        <AlertDialog
          ticker={alertDraft.ticker}
          initialPrice={alertDraft.price}
          interval={interval}
          {...(alertDraft.script ? { script: alertDraft.script } : {})}
          {...(alertDraft.line ? { line: alertDraft.line } : {})}
          onClose={() => setAlertDraft(null)}
        />
      )}
    </div>
  );
}

/**
 * `/?symbol=EXCHANGE:SYMBOL` (links from the screener, heatmap and symbol pages) opens that
 * symbol on the active chart, then drops the parameter so a reload keeps the saved layout.
 */
function openLinkedSymbol() {
  const url = new URL(window.location.href);
  const symbol = url.searchParams.get('symbol');
  if (!symbol) return;
  if (/^[A-Z0-9_]+:[A-Z0-9._-]+$/.test(symbol)) layoutSync.linkSymbol(symbol);
  url.searchParams.delete('symbol');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}

/** Alt+key drawing shortcuts (shown in tool tooltips). */
export const SHORTCUTS: Record<string, ToolId> = {
  KeyT: 'trend-line',
  KeyH: 'horizontal-line',
  KeyJ: 'horizontal-ray',
  KeyV: 'vertical-line',
  KeyC: 'cross-line',
  KeyF: 'fib-retracement',
  KeyR: 'rectangle',
  KeyP: 'parallel-channel',
  KeyL: 'long-position',
  KeyS: 'short-position',
};

const GRID_CLASS: Record<string, string> = {
  '1': 'grid-cols-1 grid-rows-1',
  '1x2': 'grid-cols-2 grid-rows-1',
  '2x1': 'grid-cols-1 grid-rows-2',
  '2x2': 'grid-cols-2 grid-rows-2',
  '1x3': 'grid-cols-3 grid-rows-1',
  '3x1': 'grid-cols-1 grid-rows-3',
  '2x3': 'grid-cols-3 grid-rows-2',
  '4x2': 'grid-cols-4 grid-rows-2',
};

function ChartGrid() {
  const grid = useWorkspace((s) => s.grid);
  const ids = useWorkspace(useShallow((s) => s.charts.map((c) => c.id)));
  const active = useWorkspace((s) => s.activeChart);
  return (
    <div className={`grid h-full gap-px bg-border ${GRID_CLASS[grid]}`}>
      {ids.map((id) => (
        <div
          key={id}
          className={`relative min-h-0 min-w-0 bg-bg ${
            ids.length > 1 && id === active
              ? 'outline outline-1 -outline-offset-1 outline-accent'
              : ''
          }`}
        >
          <ChartView id={id} />
        </div>
      ))}
    </div>
  );
}
