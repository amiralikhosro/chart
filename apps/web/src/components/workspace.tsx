'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@repo/ui';
import type { Interval } from '@repo/types';
import { exchangeOf, symbolOf } from '@/lib/format';
import {
  DELAYED_SECONDS,
  delayedSeconds,
  hasSeconds,
  NO_SECONDS,
  secondsTicker,
  SPOT_SECONDS,
} from '@/lib/intervals';
import { SHORTCUTS } from '@/lib/shortcuts';
import { useDocumentTitle } from '@/lib/use-document-title';
import { cloneDrawing, copyDrawing, pasteDrawing, stepDrawingHistory } from '@/lib/drawing-actions';
import { ChartContextMenu } from './chart-context-menu';
import { ProviderSwitcher } from './provider-switcher';
import { useAccess } from '@/lib/access';
import { useWorkspace } from '@/lib/store';
import { useLayoutSync } from '@/lib/use-layout-sync';
import { layoutSync } from '@/lib/layout-sync';
import { useScriptEditor } from '@/lib/script-editor-state';
import { useAlertStream } from '@/lib/use-alerts';
import { usePaperStream } from '@/lib/use-paper';
import { startTabSync } from '@/lib/tab-sync';
import { ChartBoundary } from './chart-boundary';
import { SidePanel } from './side-panel';
import { Toasts } from './toasts';
import { AccountMenu } from './account-menu';
import { IntervalMenu } from './interval-menu';
import { ChartTypeMenu } from './chart-type-menu';
import { ScaleMenu } from './scale-menu';
import { SnapshotButton } from './snapshot-button';
import { DrawingToolbar } from './drawing-toolbar';
import { LayoutGridMenu } from './layout-grid-menu';
import { LayoutMenu } from './layout-menu';
import { SecondTimeframeMenu } from './second-timeframe-menu';
import { IndicatorsMenu } from './indicators-menu';
import { StatusBar } from './status-bar';
import { SiteNav } from './site-nav';
import { SymbolSearch } from './symbol-search';
import { ToolIcon } from './tool-icons';

// Canvas charts are browser-only.
const ChartView = dynamic(() => import('./chart-view').then((m) => m.ChartView), { ssr: false });
// Panels and dialogs that render only once opened load on demand: the script editor
// alone brings CodeMirror, which no chart-only visit needs.
const ScriptEditor = dynamic(() => import('./script-editor').then((m) => m.ScriptEditor), {
  ssr: false,
});
const DrawingSettings = dynamic(() => import('./drawing-settings').then((m) => m.DrawingSettings), {
  ssr: false,
});
const SeriesSettings = dynamic(() => import('./series-settings').then((m) => m.SeriesSettings), {
  ssr: false,
});
const ShortcutsDialog = dynamic(() => import('./shortcuts-dialog').then((m) => m.ShortcutsDialog), {
  ssr: false,
});
const AlertDialog = dynamic(() => import('./alert-dialog').then((m) => m.AlertDialog), {
  ssr: false,
});

// Quick buttons; the full set (2m…12M) is in IntervalMenu.
const INTERVALS: Interval[] = ['1s', '1m', '5m', '15m', '30m', '1h', '2h', '4h', '1D', '1W', '1M'];

/** Tab title with the live price: a leaf, so price ticks don't re-render the workspace. */
function DocumentTitle({ ticker }: { ticker: string }) {
  useDocumentTitle(ticker);
  return null;
}

export function Workspace() {
  // Selectors: re-render on these fields only, not on every drag/tick in the store.
  const ticker = useWorkspace((s) => s.ticker);
  const interval = useWorkspace((s) => s.interval);
  const [panelOpen, setPanelOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const drawingSettings = useWorkspace((s) => s.drawingSettings);
  const seriesSettingsOpen = useWorkspace((s) => s.seriesSettingsOpen);
  const contextMenu = useWorkspace((s) => s.contextMenu);
  const closeContextMenu = useCallback(() => useWorkspace.getState().setContextMenu(null), []);
  const setDrawingSettings = useWorkspace((s) => s.setDrawingSettings);
  const theme = useWorkspace((s) => s.theme);
  const setInterval = useWorkspace((s) => s.setInterval);
  const toggleTheme = useWorkspace((s) => s.toggleTheme);
  const setSearchOpen = useWorkspace((s) => s.setSearchOpen);

  useEffect(() => {
    void Promise.resolve(useWorkspace.persist.rehydrate()).then(openLinkedSymbol);
    void useScriptEditor.persist.rehydrate();
    return startTabSync();
  }, []);
  const { can } = useAccess();
  const panelTab = useScriptEditor((s) => s.tab);
  // The open panel is persisted: a guest must not get it back from an earlier sign-in.
  const editorOpen =
    useScriptEditor((s) => s.open) && can(panelTab === 'trading' ? 'paperTrading' : 'scripts');

  // One keyboard handler for the workspace, acting on the active chart (not one per chart).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // Text fields keep the browser's own undo. A focused <select> (time zone, watchlist)
      // has no text undo, so Ctrl/⌘+Z still steps the drawing history.
      const textField = t?.closest(
        'textarea, [contenteditable="true"], input:not([type]), input[type="text"], input[type="search"], input[type="password"], input[type="email"], input[type="url"], input[type="tel"], input[type="number"]',
      );
      if (textField) return;
      const s = useWorkspace.getState();
      const chart = s.chart;
      if (!chart) return;
      // Undo / redo drawing changes on this symbol.
      const mod = e.ctrlKey || e.metaKey;
      const undo = mod && !e.shiftKey && e.key.toLowerCase() === 'z';
      const redo =
        mod && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'));
      if (undo || redo) {
        e.preventDefault();
        stepDrawingHistory(undo ? 'undo' : 'redo');
        return;
      }
      if (t?.closest('input, select')) return;
      // Alt+letter picks a drawing tool (e.code: Alt changes e.key on macOS).
      if (e.altKey && !e.ctrlKey && !e.metaKey && SHORTCUTS[e.code]) {
        e.preventDefault();
        s.setActiveTool(SHORTCUTS[e.code]!);
        return;
      }
      // Copy / paste / duplicate drawings (text selections keep the browser's copy).
      const selected = chart.selectedDrawings();
      const key = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey) {
        if (key === 'a') {
          e.preventDefault();
          chart.selectAllDrawings();
          return;
        }
        if (key === 'c' && selected.length && !window.getSelection()?.toString()) {
          if (copyDrawing(selected)) e.preventDefault();
          return;
        }
        if (key === 'v') {
          if (pasteDrawing()) e.preventDefault();
          return;
        }
        if (key === 'd' && selected.length) {
          e.preventDefault();
          cloneDrawing(selected);
          return;
        }
      }
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (e.altKey && e.code === 'KeyR') {
        e.preventDefault();
        chart.resetView();
        return;
      }
      if (e.key === 'Enter' && s.activeTool) {
        // Ends an open-ended drawing in progress (path); a no-op for every other tool.
        chart.finishDrawing();
        return;
      }
      if (e.key === 'Escape') {
        chart.cancelDrawing();
        s.setActiveTool(null);
        s.setReplayPick(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && chart.selectedDrawing()) {
        e.preventDefault();
        chart.deleteSelectedDrawings();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useLayoutSync();
  useAlertStream();
  usePaperStream();
  const alertDraft = useWorkspace((s) => s.alertDraft);
  const setAlertDraft = useWorkspace((s) => s.setAlertDraft);
  const replayPicking = useWorkspace((s) => s.replayPick !== null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto]">
      <DocumentTitle ticker={ticker} />
      {/* Phones: one row that scrolls sideways instead of wrapping over the chart. */}
      <header className="flex min-w-0 flex-nowrap items-center gap-1 overflow-x-auto border-b border-border bg-surface px-2 py-1.5 md:flex-wrap md:overflow-visible">
        <SiteNav className="mr-1 border-r border-border pr-2" />
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="flex min-w-[6rem] xl:min-w-[9.5rem] items-center justify-between gap-2 rounded-md px-2.5 py-1.5 font-mono text-sm font-semibold tabular-nums transition-colors duration-[var(--duration-ui)] ease-[var(--ease-out)] hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-[0.98]"
          aria-label={`Symbol ${symbolOf(ticker)} on ${exchangeOf(ticker)}, change symbol`}
        >
          {symbolOf(ticker)}
          <kbd className="hidden rounded border border-border px-1 font-sans text-2xs font-normal text-fg-muted xl:inline">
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
              disabled={i === '1s' && secondsTicker(ticker) === null}
              title={
                i !== '1s'
                  ? undefined
                  : delayedSeconds(ticker)
                    ? DELAYED_SECONDS
                    : hasSeconds(ticker)
                      ? undefined
                      : secondsTicker(ticker)
                        ? SPOT_SECONDS
                        : NO_SECONDS
              }
              // Compact: the whole toolbar fits one row on a laptop screen.
              className={`px-2! font-mono tabular-nums ${
                i === interval ? 'bg-surface-raised text-fg ring-1 ring-inset ring-border' : ''
              }`}
              onClick={() => setInterval(i)}
            >
              {i}
            </Button>
          ))}
          <IntervalMenu quick={INTERVALS} />
        </div>
        <span className="mx-2 h-5 w-px bg-border" aria-hidden />
        <ChartTypeMenu />
        <ScaleMenu />
        <span className="mx-2 h-5 w-px bg-border" aria-hidden />
        <IndicatorsMenu />
        {can('multiChart') && (
          <>
            <LayoutGridMenu />
            <SecondTimeframeMenu />
          </>
        )}
        <Button
          variant="ghost"
          className="px-2!"
          onClick={() => useWorkspace.getState().setSearchOpen(true, 'compare')}
          aria-label="Compare"
          title="Compare"
        >
          <ToolIcon tool="compare" />
          <span className="hidden xl:inline">Compare</span>
        </Button>
        {can('replay') && (
          <Button
            variant="ghost"
            className="px-2!"
            aria-pressed={replayPicking}
            onClick={() => {
              const s = useWorkspace.getState();
              s.setReplayPick(s.replayPick ? null : s.activeChart);
            }}
            aria-label="Replay"
            title="Replay"
          >
            <ToolIcon tool="replay" />
            <span className="hidden xl:inline">Replay</span>
          </Button>
        )}
        {can('scripts') && (
          <Button
            variant="ghost"
            className="px-2!"
            aria-pressed={editorOpen && panelTab !== 'trading'}
            onClick={() => {
              const s = useScriptEditor.getState();
              if (editorOpen && s.tab !== 'trading') s.setOpen(false);
              else s.setTab('editor');
            }}
            aria-label="Script"
            title="Script"
          >
            <ToolIcon tool="script" />
            <span className="hidden xl:inline">Script</span>
          </Button>
        )}
        {can('paperTrading') && (
          <Button
            variant="ghost"
            className="px-2!"
            aria-pressed={editorOpen && panelTab === 'trading'}
            onClick={() => {
              const s = useScriptEditor.getState();
              if (editorOpen && s.tab === 'trading') s.setOpen(false);
              else s.setTab('trading');
            }}
            aria-label="Trade"
            title="Trade"
          >
            <ToolIcon tool="trade" />
            <span className="hidden xl:inline">Trade</span>
          </Button>
        )}
        {can('alerts') && (
          <Button
            variant="ghost"
            className="px-2!"
            onClick={() => setAlertDraft({ ticker })}
            aria-label="Create alert"
            title="Create alert"
          >
            <ToolIcon tool="bell" />
            <span className="hidden xl:inline">Alert</span>
          </Button>
        )}
        <div className="ml-auto flex items-center gap-1">
          <SnapshotButton />
          <LayoutMenu />
          <Button
            variant="ghost"
            className="px-2!"
            onClick={toggleTheme}
            aria-label={`${theme === 'dark' ? 'Light' : 'Dark'} theme`}
            title={`${theme === 'dark' ? 'Light' : 'Dark'} theme`}
          >
            <ToolIcon tool={theme === 'dark' ? 'sun' : 'moon'} />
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
      <div className="relative grid min-h-0 grid-cols-[auto_1fr] md:grid-cols-[auto_1fr_19rem]">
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
              ? 'absolute inset-y-0 right-0 z-30 flex w-[min(20rem,90vw)] shadow-menu md:static md:w-auto md:shadow-none'
              : 'hidden md:flex'
          }`}
        >
          <SidePanel />
        </div>
      </div>
      <StatusBar />
      <SymbolSearch />
      <Toasts />
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      {contextMenu && <ChartContextMenu menu={contextMenu} onClose={closeContextMenu} />}
      {seriesSettingsOpen && (
        <SeriesSettings onClose={() => useWorkspace.getState().setSeriesSettingsOpen(false)} />
      )}
      {drawingSettings && (
        <DrawingSettings id={drawingSettings} onClose={() => setDrawingSettings(null)} />
      )}
      {alertDraft && can('alerts') && (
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
  const all = useWorkspace(useShallow((s) => s.charts.map((c) => c.id)));
  const active = useWorkspace((s) => s.activeChart);
  const { viewer, can } = useAccess();
  // Guests see the active chart of a saved grid; the others stay in the workspace for later.
  const single = viewer === 'guest' && !can('multiChart');
  const ids = single ? [active] : all;
  return (
    <div className={`grid h-full gap-px bg-border ${GRID_CLASS[single ? '1' : grid]}`}>
      {ids.map((id) => (
        <div
          key={id}
          className={`relative min-h-0 min-w-0 bg-bg ${
            ids.length > 1 && id === active
              ? 'outline outline-1 -outline-offset-1 outline-accent'
              : ''
          }`}
        >
          <ChartBoundary id={id}>
            <ChartView id={id} />
          </ChartBoundary>
        </div>
      ))}
    </div>
  );
}
