'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { DELAYED_SECONDS, delayedSeconds, hasSeconds, NO_SECONDS } from '@/lib/intervals';
import { barCloseTime, intervalKind } from '@/lib/time-zone';
import { drawingHistory } from '@/lib/drawing-history';
import { toolDefaultsOf } from '@/lib/drawing-presets';
import { createChartCore, type ChartCore, type ChartTheme, type Drawing } from '@repo/chart-core';
import type { Bar } from '@repo/types';
import { fetchBars } from '@/lib/api';
import { ChartFeed, type FeedState } from '@/lib/chart-feed';
import { resolveColor } from '@/lib/css-color';
import { autoPrecision } from '@/lib/format';
import { useToasts } from '@/lib/toasts';
import { loadEngine, type Engine } from '@/lib/engine';
import { heikinAshi, type Palette } from '@/lib/indicators';
import { getRealtime } from '@/lib/realtime-client';
import { useWorkspace } from '@/lib/store';
import { useStudies } from '@/lib/use-studies';
import { roleOf } from '@/lib/second-timeframe';
import { syncBus } from '@/lib/sync-bus';
import { useSymbol } from '@/lib/use-symbol';
import { useAlertList } from '@/lib/use-alerts';
import { usePaper, usePaperActions } from '@/lib/use-paper';
import { tradeLines, orderIdOfLine } from '@/lib/trade-lines';
import { BrickView, autoParams, isBrickKind, toBricks, type BrickParams } from '@/lib/bricks';
import { DrawingProperties as DrawingPropertiesBar } from './drawing-properties';
import { FavoriteToolbar as FavoriteToolbarBar } from './favorite-toolbar';
import { Legend } from './legend';
import { ReplayControls } from './replay-controls';
import { INDICATOR_BY_ID, resolveParams, toColumns } from '@/lib/indicators';

/** Live ticks recompute studies at most this often (ms); history changes do at once. */
const STUDY_EVERY = 250;

/** Index of the first bar at or after `time` (bars are sorted by time). */
function lowerBound(bars: readonly Bar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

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
      profileInside: v('--color-accent', 0.28),
      profileOutside: v('--color-fg-muted', 0.16),
      profilePoc: v('--color-study-2', 0.85),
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

// Prop-less overlays read the store themselves: memoized so the per-frame legend/crosshair
// state of ChartView doesn't re-render them.
const DrawingProperties = memo(DrawingPropertiesBar);
const FavoriteToolbar = memo(FavoriteToolbarBar);

export function ChartView({ id }: { id: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [chart, setChart] = useState<ChartCore | null>(null);
  const [palette, setPalette] = useState<Palette | null>(null);
  const [feedState, setFeedState] = useState<FeedState>({ status: 'loading' });
  /** Bumped by Retry: restarts the data feed. */
  const [feedAttempt, setFeedAttempt] = useState(0);
  /** Box/reversal/range of the brick chart type in use (null for time-based charts). */
  const [brickInfo, setBrickInfo] = useState<number | null>(null);
  const [hovered, setHovered] = useState<Bar | null>(null);
  const [last, setLast] = useState<{ bar: Bar; prev?: Bar } | null>(null);
  // Selectors keep the other charts from re-rendering on this one's changes.
  const state = useWorkspace((s) => s.charts.find((c) => c.id === id));
  const isActive = useWorkspace((s) => s.activeChart === id);
  const theme = useWorkspace((s) => s.theme);
  const activeTool = useWorkspace((s) => s.activeTool);
  const magnet = useWorkspace((s) => s.magnet);
  const magnetMode = useWorkspace((s) => s.magnetMode);
  const timeZone = useWorkspace((s) => s.timeZone);
  const drawingStyle = useWorkspace((s) => s.drawingStyle);
  const hydrated = useWorkspace((s) => s.hydrated);
  const layoutRevision = useWorkspace((s) => s.layoutRevision);
  const sync = useWorkspace((s) => s.sync);
  const role = useWorkspace((s) => roleOf(s.secondary, id));
  const ticker = state?.ticker ?? 'BINANCE:BTCUSDT';
  const interval = state?.interval ?? '1h';
  const seriesKind = state?.seriesKind ?? 'candles';
  const studies = useMemo(() => state?.studies ?? [], [state?.studies]);
  const compare = useMemo(() => state?.compare ?? [], [state?.compare]);
  const replayPick = useWorkspace((s) => s.replayPick === id);
  /** Bar replay: the history being replayed and how far into it we are. */
  const [replay, setReplay] = useState<{ bars: Bar[]; cursor: number } | null>(null);
  // Replay belongs to one symbol and interval: a switch ends it (else the old symbol's
  // replayed bars stay on screen under the new one's legend, drawings and price lines).
  useEffect(() => setReplay(null), [ticker, interval]);
  /** The feed's current bars (for replay start and the volume profile). */
  const barsRef = useRef<readonly Bar[]>([]);
  /** Ticker and interval of the bars on screen. */
  const shownRef = useRef<string | null>(null);
  const drawingsForTicker = useWorkspace((s) => s.drawings[ticker]);
  const tickerRef = useRef(ticker);
  tickerRef.current = ticker;
  const syncRef = useRef(sync);
  syncRef.current = sync;
  /** The drawing list this chart last emitted: don't push it back into the same chart. */
  const emitted = useRef<Drawing[] | null>(null);
  const symbol = useSymbol(ticker);
  // Until the symbol is known, the price itself says how many decimals it needs (never 0.00).
  const precision = symbol.data?.pricePrecision ?? autoPrecision(last?.bar.close ?? 1);
  const study = useStudies({ chart, engine, studies, interval, palette, precision });
  const studyRef = useRef(study);
  studyRef.current = study;

  useEffect(() => {
    let cancelled = false;
    loadEngine().then(
      (e) => !cancelled && setEngine(e),
      () =>
        !cancelled &&
        setFeedState({ status: 'error', message: 'the indicator engine did not download' }),
    );
    return () => {
      cancelled = true;
    };
  }, [feedAttempt]);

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
          drawingHistory.record(tickerRef.current, s.drawings[tickerRef.current] ?? [], e.drawings);
          s.setDrawings(tickerRef.current, e.drawings);
        } else if (e.type === 'select') s.setSelectedDrawing(e.id, e.ids);
        else if (e.type === 'notice') useToasts.getState().push({ title: e.message, tone: 'info' });
        else if (e.type === 'settings') s.setDrawingSettings(e.id);
        else if (e.type === 'series-settings') {
          s.setActiveChart(id);
          s.setSeriesSettingsOpen(true);
        } else if (e.type === 'context') {
          s.setActiveChart(id);
          s.setContextMenu({
            id: e.id,
            clientX: e.clientX,
            clientY: e.clientY,
            price: e.price,
            time: e.time,
          });
        } else s.setActiveTool(null); // tool finished: back to the cursor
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

  // Active alerts, the paper position and working orders on this symbol show as labeled
  // levels on the price axis; working orders can be dragged to a new price.
  const alerts = useAlertList();
  const paper = usePaper();
  const { modify } = usePaperActions();
  const dragging = useRef(false);
  // Bumped when a drag ends: the lines are re-drawn from the data even when it didn't change
  // (a rejected move leaves the account identical, and the line must snap back).
  const [linesRev, setLinesRev] = useState(0);
  useEffect(() => {
    if (!chart || !palette || dragging.current) return;
    chart.setPriceLines([
      ...(alerts.data ?? [])
        .filter((a) => a.ticker === ticker && a.status === 'active' && a.price != null)
        .map((a) => ({
          id: a.id,
          price: a.price!,
          color: palette.study[1]!,
          title: 'Alert',
          dashed: true,
        })),
      ...tradeLines(paper.data, ticker, palette),
    ]);
  }, [chart, palette, alerts.data, paper.data, ticker, linesRev]);
  useEffect(() => {
    if (!chart) return;
    return chart.onPriceLineDrag(({ id, price, phase }) => {
      const orderId = orderIdOfLine(id);
      if (!orderId) return;
      dragging.current = phase === 'move';
      if (phase !== 'end') return;
      const order = paper.data?.openOrders.find((o) => o.id === orderId);
      // Rounding to a guessed precision would move the order to another price.
      if (!order || !symbol.data) return setLinesRev((n) => n + 1);
      const p = Number(price.toFixed(precision));
      modify.mutate(
        order.type === 'stop' ? { id: orderId, stopPrice: p } : { id: orderId, limitPrice: p },
        { onSettled: () => setLinesRev((n) => n + 1) },
      );
    });
  }, [chart, paper.data, modify, precision, symbol.data]);

  // Tools act on the active chart only.
  useEffect(() => {
    chart?.setDrawingTool(isActive ? activeTool : null);
  }, [chart, activeTool, isActive]);

  useEffect(() => {
    chart?.setMagnet(magnet ? magnetMode : 'off');
  }, [chart, magnet, magnetMode]);
  useEffect(() => {
    chart?.setTimeZone(timeZone);
  }, [chart, timeZone]);
  // Time left in the current bar, beside the last price (not for brick charts: their bars
  // aren't time-based).
  useEffect(() => {
    chart?.setBarCountdown(isBrickKind(seriesKind) ? null : barCloseTime(interval));
    chart?.setDrawingIntervalKind(intervalKind(interval));
  }, [chart, interval, seriesKind]);

  useEffect(() => {
    chart?.setDrawingStyle(drawingStyle);
  }, [chart, drawingStyle]);

  // New drawings of a tool start from its default preset (saved customization), if any.
  const toolPresets = useWorkspace((s) => s.toolPresets);
  const toolDefaultPresets = useWorkspace((s) => s.toolDefaultPresets);
  useEffect(() => {
    chart?.setToolDefaults(toolDefaultsOf(toolPresets, toolDefaultPresets));
  }, [chart, toolPresets, toolDefaultPresets]);

  // One feed per chart + ticker + interval. The wrapper mirrors the bars for studies/legend.
  useEffect(() => {
    // Replay owns the chart's data; a fresh feed starts when it ends (Fable #19).
    if (!chart || replay) return;
    const rt = getRealtime();
    // Never the previous symbol's candles and price under the new one's name.
    const shows = `${ticker}|${interval}`;
    if (shownRef.current !== shows) {
      shownRef.current = shows;
      barsRef.current = [];
      chart.setBars([]);
      // A price range set by hand belongs to the old symbol: kept, it hides the new one.
      chart.resetScales();
      setLast(null);
      setHovered(null);
    }
    let all: Bar[] = [];
    // History changes publish at once; live ticks (up to ~10/s per symbol) only move the
    // chart's last bar immediately, and the React/legend/study work is coalesced: once per
    // frame for the legend and profile, at most STUDY_EVERY for studies (their tail).
    let frame: number | null = null;
    let studyTimer: ReturnType<typeof setTimeout> | null = null;
    let studiedAt = 0;
    const studies = (now: boolean) => {
      // Heavy studies run less often: at most a tenth of the main thread.
      const every = Math.max(STUDY_EVERY, 10 * studyRef.current.cost());
      const wait = every - (performance.now() - studiedAt);
      if (now || wait <= 0) {
        if (studyTimer !== null) clearTimeout(studyTimer);
        studyTimer = null;
        studiedAt = performance.now();
        studyRef.current.onBars(all);
      } else studyTimer ??= setTimeout(() => studies(true), wait);
    };
    const publish = () => {
      barsRef.current = all;
      setLast(all.length ? { bar: all.at(-1)!, prev: all.at(-2) } : null);
      studies(true);
      profileRef.current();
    };
    const publishTick = () => {
      barsRef.current = all;
      frame ??= requestAnimationFrame(() => {
        frame = null;
        setLast(all.length ? { bar: all.at(-1)!, prev: all.at(-2) } : null);
        profileRef.current();
        studies(false);
      });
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
      dropOldestBars: (count: number) => {
        if (count > 0 && count < all.length) all = all.slice(count);
        chart.dropOldestBars(count);
        publish();
      },
      updateBar: (bar: Bar) => {
        const tail = all.at(-1);
        if (tail && bar.time < tail.time) return;
        if (tail && bar.time === tail.time) all[all.length - 1] = bar;
        else all.push(bar);
        chart.updateBar(bar);
        publishTick();
      },
      fitContent: () => chart.fitContent(),
      onNearStart: (cb: () => void) => chart.onNearStart(cb),
    };
    // Brick chart types: the feed's time bars become bricks before the chart (and the
    // studies, which compute on what the chart shows) see them.
    const brickKind = engine && isBrickKind(seriesKind) ? seriesKind : null;
    let feedSink: typeof sink = sink;
    if (brickKind && engine) {
      let params: BrickParams | null = null;
      const view = new BrickView((src) => toBricks(engine, brickKind, src, params!), {
        setBars: sink.setBars,
        updateBar: sink.updateBar,
      });
      feedSink = {
        ...sink,
        setBars: (bars) => {
          params ??= autoParams(engine, brickKind, bars);
          setBrickInfo(params.size);
          view.setBars(bars);
        },
        prependBars: (bars) => view.prependBars(bars),
        updateBar: (bar) => view.updateBar(bar),
        // Trim source bricks, not the displayed brick series indices.
        dropOldestBars: (count) => view.dropOldestSource(count),
      };
    } else setBrickInfo(null);
    const feed = new ChartFeed(
      feedSink,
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
    return () => {
      feed.dispose();
      if (frame !== null) cancelAnimationFrame(frame);
      if (studyTimer !== null) clearTimeout(studyTimer);
    };
    // Only replay on/off matters here, not each step; the series kind only when it changes
    // between time bars and bricks or between brick types (deliberate dependencies).
  }, [
    chart,
    ticker,
    interval,
    replay === null,
    isBrickKind(seriesKind) ? seriesKind : 'time',
    engine,
    feedAttempt,
  ]);

  // Compared symbols: one feed each, same interval, drawn as lines on a percent scale.
  useEffect(() => {
    // Compared lines live on the time axis; brick charts have none.
    if (!chart || !palette || replay || isBrickKind(seriesKind)) return;
    const rt = getRealtime();
    const feeds = compare.map((t, i) => {
      const color = palette.study[(i + 2) % palette.study.length]!;
      const feed = new ChartFeed(
        {
          setBars: (bars) => chart.setCompare(t, bars, color),
          prependBars: (bars) => chart.prependCompare(t, bars),
          updateBar: (bar) => chart.updateCompare(t, bar),
          fitContent: () => {},
          onNearStart: (cb) => chart.onNearStart(cb),
        },
        {
          fetchBars,
          subscribe: (tk, iv, cb) => rt.subscribe(tk, iv, cb),
          onReconnect: (cb) => rt.onReconnect(cb),
        },
        t,
        interval,
      );
      void feed.start();
      return feed;
    });
    return () => {
      feeds.forEach((f) => f.dispose());
      compare.forEach((t) => chart.removeCompare(t));
    };
    // Only replay on/off matters here, not each step (deliberate dependency).
  }, [chart, palette, compare, interval, replay === null, isBrickKind(seriesKind)]);

  // Fixed range volume profile drawings: the profile of the bars between two times, binned by
  // the engine (the same golden-tested function as the visible-range profile).
  useEffect(() => {
    if (!chart || !engine) return;
    chart.setProfileProvider((from, to, rows, valueArea) => {
      const bars = barsRef.current;
      const lo = lowerBound(bars, from);
      const hi = lowerBound(bars, to + 1);
      if (hi - lo < 1) return null;
      const c = toColumns(bars.slice(lo, hi));
      const flat = engine.volume_profile(c.high, c.low, c.volume, rows, valueArea);
      return {
        low: flat[0]!,
        high: flat[1]!,
        poc: flat[2]!,
        valueAreaLow: flat[3]!,
        valueAreaHigh: flat[4]!,
        rows: flat.subarray(5),
      };
    });
    return () => chart.setProfileProvider(null);
  }, [chart, engine]);

  // Volume profile of the visible bars (computed in WASM), once per frame at most.
  const profileInst = studies.find((x) => !x.hidden && INDICATOR_BY_ID.get(x.type)?.profile);
  const profileRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!chart || !engine) return;
    if (!profileInst) {
      chart.setVolumeProfile(null);
      profileRef.current = () => {};
      return;
    }
    const def = INDICATOR_BY_ID.get(profileInst.type)!;
    const { rows, valueArea } = resolveParams(def, profileInst.params);
    let frame: number | null = null;
    const compute = () => {
      frame = null;
      const range = chart.visibleBarRange();
      const bars = barsRef.current;
      if (!range || bars.length === 0) return chart.setVolumeProfile(null);
      const c = toColumns(bars.slice(range.from, range.to + 1));
      // [low, high, poc, valueAreaLow, valueAreaHigh, ...rows]
      const flat = engine.volume_profile(c.high, c.low, c.volume, rows!, valueArea! / 100);
      chart.setVolumeProfile({
        low: flat[0]!,
        high: flat[1]!,
        poc: flat[2]!,
        valueAreaLow: flat[3]!,
        valueAreaHigh: flat[4]!,
        rows: flat.subarray(5),
      });
    };
    const schedule = () => {
      frame ??= requestAnimationFrame(compute);
    };
    profileRef.current = schedule;
    schedule();
    const off = chart.onVisibleBarsChange(schedule);
    return () => {
      off();
      if (frame !== null) cancelAnimationFrame(frame);
      profileRef.current = () => {};
    };
  }, [chart, engine, profileInst]);

  // Bar replay: pick the start bar with a click (own pointer events: the chart library
  // drops a press that follows another within its double-click window).
  const pickFrom = useRef<{ x: number; y: number } | null>(null);
  const onPickDown = (e: React.PointerEvent) => {
    pickFrom.current = replayPick ? { x: e.clientX, y: e.clientY } : null;
  };
  const onPickUp = (e: React.PointerEvent) => {
    const from = pickFrom.current;
    pickFrom.current = null;
    if (!chart || !replayPick || !from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4)
      return;
    const time = chart.timeAtClient(e.clientX, e.clientY);
    if (time === null) return;
    const bars = [...barsRef.current];
    const cursor = bars.findIndex((b) => b.time >= time);
    useWorkspace.getState().setReplayPick(null);
    if (cursor > 0) setReplay({ bars, cursor });
  };

  const replayShown = useRef(-1);
  useEffect(() => {
    if (!chart) return;
    if (!replay) {
      replayShown.current = -1;
      return;
    }
    const shown = replay.bars.slice(0, replay.cursor + 1);
    // One step forward appends a bar (the chart animates it); jumps replace the data.
    if (replay.cursor === replayShown.current + 1 && replayShown.current >= 0)
      chart.updateBar(shown.at(-1)!);
    else chart.setBars(shown);
    replayShown.current = replay.cursor;
    // Studies and the profile follow the replayed prefix (planner: step = append, back = full).
    barsRef.current = shown;
    setLast({ bar: shown.at(-1)!, prev: shown.at(-2) });
    studyRef.current.onBars(shown);
    profileRef.current();
  }, [chart, replay]);

  useEffect(() => {
    chart?.setSeriesKind(seriesKind);
  }, [chart, seriesKind]);

  const scale = state?.scale;
  useEffect(() => {
    if (chart && scale) chart.setScale(scale);
  }, [chart, scale]);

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

  const gridLines = useWorkspace((s) => s.gridLines);
  useEffect(() => {
    chart?.setGrid(gridLines);
  }, [chart, gridLines]);

  // End-to-end tests read chart state (price range etc.) through this; dev builds only.
  useEffect(() => {
    // For tests only: CI builds for production with NEXT_PUBLIC_E2E set.
    if (!chart || (process.env.NODE_ENV === 'production' && !process.env.NEXT_PUBLIC_E2E)) return;
    const w = window as unknown as { __charts?: Record<string, unknown> };
    (w.__charts ??= {})[id] = chart;
    return () => {
      delete w.__charts?.[id];
    };
  }, [chart, id]);

  const seriesStyle = useWorkspace((s) => s.seriesStyle);
  useEffect(() => {
    chart?.setSeriesStyle(seriesStyle);
  }, [chart, seriesStyle, theme]);

  // The running bar keeps changing while the pointer rests on it.
  const legendBar = (hovered?.time === last?.bar.time ? last?.bar : hovered) ?? last?.bar ?? null;
  const prev = useMemo(() => (hovered ? undefined : last?.prev), [hovered, last]);

  return (
    <div
      className={`relative h-full w-full ${isActive ? '' : 'opacity-95'}`}
      data-chart-id={id}
      data-active={isActive}
      // Capture: activate before a drawing tool or the chart handles the press.
      onPointerDownCapture={(e) => {
        useWorkspace.getState().setActiveChart(id);
        onPickDown(e);
      }}
      onPointerUpCapture={onPickUp}
    >
      <div ref={containerRef} className="h-full w-full" data-testid="chart" />
      {isActive && <FavoriteToolbar />}
      {isActive && <DrawingProperties />}
      {replayPick && (
        <p className="pointer-events-none absolute left-1/2 top-12 z-20 -translate-x-1/2 rounded-md bg-surface px-3 py-1.5 text-sm shadow-lg">
          Click a bar to start replay from there · Esc to cancel
        </p>
      )}
      {replay && (
        <ReplayControls
          cursor={replay.cursor}
          total={replay.bars.length}
          onStep={(n) =>
            setReplay((r) =>
              r ? { ...r, cursor: Math.min(r.bars.length - 1, Math.max(1, r.cursor + n)) } : r,
            )
          }
          onExit={() => setReplay(null)}
        />
      )}
      <Legend
        compare={compare}
        studies={studies}
        ticker={ticker}
        interval={interval}
        name={symbol.data?.name}
        precision={precision}
        bar={legendBar}
        prev={prev}
        brick={brickInfo === null ? null : { kind: seriesKind, size: brickInfo }}
        role={role}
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
          <button
            type="button"
            onClick={() => setFeedAttempt((n) => n + 1)}
            className="ml-3 rounded border border-border px-2 py-0.5 text-fg hover:bg-surface-raised"
          >
            Retry
          </button>
        </p>
      )}
      {feedState.status === 'ready' && feedState.bars === 0 && (
        <p className="pointer-events-none absolute inset-0 grid place-items-center px-6 text-center text-sm text-fg-muted">
          {interval === '1s'
            ? delayedSeconds(ticker)
              ? `No data yet. ${DELAYED_SECONDS}.`
              : hasSeconds(ticker)
                ? 'No trades yet. 1-second bars are built from live trades and appear with the next one.'
                : `${NO_SECONDS}.`
            : 'No data yet for this interval'}
        </p>
      )}
    </div>
  );
}
