'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createChartCore, type ChartCore, type ChartTheme, type Drawing } from '@repo/chart-core';
import type { Bar } from '@repo/types';
import { fetchBars } from '@/lib/api';
import { ChartFeed, type FeedState } from '@/lib/chart-feed';
import { resolveColor } from '@/lib/css-color';
import { loadEngine, type Engine } from '@/lib/engine';
import { heikinAshi, type Palette } from '@/lib/indicators';
import { getRealtime } from '@/lib/realtime-client';
import { useWorkspace } from '@/lib/store';
import { useStudies } from '@/lib/use-studies';
import { syncBus } from '@/lib/sync-bus';
import { useSymbol } from '@/lib/use-symbol';
import { useAlertList } from '@/lib/use-alerts';
import { DrawingProperties } from './drawing-properties';
import { Legend } from './legend';

/** Reads resolved token values so the canvas matches the CSS theme. */
function themeFromCss(el: HTMLElement): { theme: ChartTheme; palette: Palette } {
  const css = getComputedStyle(el);
  const v = (name: string, alpha?: number) =>
    resolveColor(css.getPropertyValue(name).trim(), alpha);
  return {
    theme: {
      background: v('--color-bg'),
      text: v('--color-fg-muted'),
      grid: v('--color-surface-raised'),
      up: v('--color-up'),
      down: v('--color-down'),
      line: v('--color-accent'),
      areaTop: v('--color-accent', 0.35),
      areaBottom: v('--color-accent', 0),
      labelBg: v('--color-surface-raised'),
      labelText: v('--color-fg'),
      anchorFill: v('--color-bg'),
    },
    palette: {
      study: [1, 2, 3, 4, 5, 6].map((i) => v(`--color-study-${i}`)),
      up: v('--color-up'),
      down: v('--color-down'),
      upMuted: v('--color-up', 0.5),
      downMuted: v('--color-down', 0.5),
      guide: v('--color-fg-muted', 0.5),
    },
  };
}

export function ChartView({ id }: { id: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [chart, setChart] = useState<ChartCore | null>(null);
  const [palette, setPalette] = useState<Palette | null>(null);
  const [feedState, setFeedState] = useState<FeedState>({ status: 'loading' });
  const [hovered, setHovered] = useState<Bar | null>(null);
  const [last, setLast] = useState<{ bar: Bar; prev?: Bar } | null>(null);
  // Selectors keep the other charts from re-rendering on this one's changes.
  const state = useWorkspace((s) => s.charts.find((c) => c.id === id));
  const isActive = useWorkspace((s) => s.activeChart === id);
  const theme = useWorkspace((s) => s.theme);
  const activeTool = useWorkspace((s) => s.activeTool);
  const magnet = useWorkspace((s) => s.magnet);
  const drawingStyle = useWorkspace((s) => s.drawingStyle);
  const hydrated = useWorkspace((s) => s.hydrated);
  const layoutRevision = useWorkspace((s) => s.layoutRevision);
  const sync = useWorkspace((s) => s.sync);
  const ticker = state?.ticker ?? 'BINANCE:BTCUSDT';
  const interval = state?.interval ?? '1h';
  const seriesKind = state?.seriesKind ?? 'candles';
  const studies = useMemo(() => state?.studies ?? [], [state?.studies]);
  const drawingsForTicker = useWorkspace((s) => s.drawings[ticker]);
  const tickerRef = useRef(ticker);
  tickerRef.current = ticker;
  const syncRef = useRef(sync);
  syncRef.current = sync;
  /** The drawing list this chart last emitted: don't push it back into the same chart. */
  const emitted = useRef<Drawing[] | null>(null);
  const symbol = useSymbol(ticker);
  const precision = symbol.data?.pricePrecision ?? 2;
  const study = useStudies({ chart, engine, studies, interval, palette, precision });
  const studyRef = useRef(study);
  studyRef.current = study;

  useEffect(() => {
    let cancelled = false;
    loadEngine().then((e) => !cancelled && setEngine(e));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !engine) return;
    const { theme: t, palette: p } = themeFromCss(el);
    const c = createChartCore(el, { theme: t, heikinAshi: (bars) => heikinAshi(engine, bars) });
    const offs = [
      c.onCrosshairBar(setHovered),
      c.onDrawingEvent((e) => {
        const s = useWorkspace.getState();
        if (e.type === 'change') {
          emitted.current = e.drawings;
          s.setDrawings(tickerRef.current, e.drawings);
        } else if (e.type === 'select') s.setSelectedDrawing(e.id);
        else s.setActiveTool(null); // tool finished: back to the cursor
      }),
      // Sync out: only user-caused moves are reported by chart-core (no echo loops).
      c.onCrosshairTime(
        (time) => syncRef.current.crosshair && syncBus.emit('crosshair', { from: id, time }),
      ),
      c.onVisibleTimeRangeChange(
        (range) => syncRef.current.time && syncBus.emit('range', { from: id, range }),
      ),
      // Sync in.
      syncBus.on(
        'crosshair',
        (e) => e.from !== id && syncRef.current.crosshair && c.setCrosshairTime(e.time),
      ),
      syncBus.on(
        'range',
        (e) => e.from !== id && syncRef.current.time && c.setVisibleTimeRange(e.range),
      ),
    ];
    setChart(c);
    useWorkspace.getState().registerChart(id, c);
    setPalette(p);
    return () => {
      offs.forEach((off) => off());
      useWorkspace.getState().registerChart(id, null);
      c.destroy();
      setChart(null);
    };
  }, [engine, id]);

  // Drawings belong to the symbol: every chart and interval of it shows them. Push when
  // the symbol, the loaded layout, or another chart's edit changes the list — but never
  // the list this chart just emitted (that would reset its in-progress interaction).
  useEffect(() => {
    if (!chart || !hydrated) return;
    const list = drawingsForTicker ?? [];
    const mine = emitted.current;
    if (mine && (mine === drawingsForTicker || (mine.length === 0 && !drawingsForTicker))) return;
    emitted.current = null;
    chart.setDrawings(list);
  }, [chart, drawingsForTicker, hydrated]);

  useEffect(() => {
    if (!chart || !hydrated) return;
    emitted.current = null;
    chart.setDrawings(useWorkspace.getState().drawings[ticker] ?? []);
    useWorkspace.getState().setSelectedDrawing(null);
  }, [chart, ticker, hydrated, layoutRevision]);

  // Active alerts on this symbol show as labeled levels on the price axis.
  const alerts = useAlertList();
  useEffect(() => {
    if (!chart || !palette) return;
    chart.setPriceLines(
      (alerts.data ?? [])
        .filter((a) => a.ticker === ticker && a.status === 'active')
        .map((a) => ({
          id: a.id,
          price: a.price,
          color: palette.study[1]!,
          title: 'Alert',
          dashed: true,
        })),
    );
  }, [chart, palette, alerts.data, ticker]);

  // Tools act on the active chart only.
  useEffect(() => {
    chart?.setDrawingTool(isActive ? activeTool : null);
  }, [chart, activeTool, isActive]);

  useEffect(() => {
    chart?.setMagnet(magnet);
  }, [chart, magnet]);

  useEffect(() => {
    chart?.setDrawingStyle(drawingStyle);
  }, [chart, drawingStyle]);

  // One feed per chart + ticker + interval. The wrapper mirrors the bars for studies/legend.
  useEffect(() => {
    if (!chart) return;
    const rt = getRealtime();
    let all: Bar[] = [];
    const publish = () => {
      setLast(all.length ? { bar: all.at(-1)!, prev: all.at(-2) } : null);
      studyRef.current.onBars(all);
    };
    const sink = {
      setBars: (bars: readonly Bar[]) => {
        all = [...bars];
        chart.setBars(bars);
        publish();
      },
      prependBars: (bars: readonly Bar[]) => {
        const first = all[0]?.time ?? Infinity;
        all = [...bars.filter((b) => b.time < first), ...all];
        chart.prependBars(bars);
        publish();
      },
      updateBar: (bar: Bar) => {
        const tail = all.at(-1);
        if (tail && bar.time < tail.time) return;
        if (tail && bar.time === tail.time) all[all.length - 1] = bar;
        else all.push(bar);
        chart.updateBar(bar);
        publish();
      },
      fitContent: () => chart.fitContent(),
      onNearStart: (cb: () => void) => chart.onNearStart(cb),
    };
    const feed = new ChartFeed(
      sink,
      {
        fetchBars,
        subscribe: (t, i, cb) => rt.subscribe(t, i, cb),
        onReconnect: (cb) => rt.onReconnect(cb),
      },
      ticker,
      interval,
      setFeedState,
    );
    void feed.start();
    return () => feed.dispose();
  }, [chart, ticker, interval]);

  useEffect(() => {
    chart?.setSeriesKind(seriesKind);
  }, [chart, seriesKind]);

  useEffect(() => {
    chart?.setPricePrecision(precision);
  }, [chart, precision]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !chart) return;
    // Child effects run before the parent's, so Workspace hasn't applied the theme
    // attribute yet; apply it here before reading the resolved tokens.
    document.documentElement.dataset.theme = theme;
    const { theme: t, palette: p } = themeFromCss(el);
    chart.setTheme(t);
    setPalette(p);
  }, [chart, theme]);

  const legendBar = hovered ?? last?.bar ?? null;
  const prev = useMemo(() => (hovered ? undefined : last?.prev), [hovered, last]);

  return (
    <div
      className={`relative h-full w-full ${isActive ? '' : 'opacity-95'}`}
      data-chart-id={id}
      data-active={isActive}
      // Capture: activate before a drawing tool or the chart handles the press.
      onPointerDownCapture={() => useWorkspace.getState().setActiveChart(id)}
    >
      <div ref={containerRef} className="h-full w-full" data-testid="chart" />
      {isActive && <DrawingProperties />}
      <Legend
        studies={studies}
        ticker={ticker}
        interval={interval}
        name={symbol.data?.name}
        precision={precision}
        bar={legendBar}
        prev={prev}
      />
      {(feedState.status === 'loading' || !engine) && (
        <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-fg-muted">
          Loading {ticker}…
        </p>
      )}
      {feedState.status === 'error' && (
        <p
          role="alert"
          className="absolute inset-x-0 top-1/2 mx-auto w-fit rounded-md border border-border bg-surface px-3 py-2 text-sm text-down"
        >
          Couldn&apos;t load {ticker}: {feedState.message}
        </p>
      )}
      {feedState.status === 'ready' && feedState.bars === 0 && (
        <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-fg-muted">
          No data yet for this interval
        </p>
      )}
    </div>
  );
}
