'use client';

import { useEffect, useRef, useState } from 'react';
import { createChartCore, type ChartCore, type ChartTheme } from '@repo/chart-core';
import type { Bar } from '@repo/types';
import { fetchBars } from '@/lib/api';
import { ChartFeed, type FeedState } from '@/lib/chart-feed';
import { resolveColor } from '@/lib/css-color';
import { getRealtime } from '@/lib/realtime-client';
import { useWorkspace } from '@/lib/store';
import { useSymbol } from '@/lib/use-symbol';
import { Legend } from './legend';

/** Reads resolved token values so the canvas matches the CSS theme. */
function themeFromCss(el: HTMLElement): ChartTheme {
  const css = getComputedStyle(el);
  const v = (name: string, alpha?: number) =>
    resolveColor(css.getPropertyValue(name).trim(), alpha);
  return {
    background: v('--color-bg'),
    text: v('--color-fg-muted'),
    grid: v('--color-surface-raised'),
    up: v('--color-up'),
    down: v('--color-down'),
    line: v('--color-accent'),
    areaTop: v('--color-accent', 0.35),
    areaBottom: v('--color-accent', 0),
  };
}

export function ChartView() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [chart, setChart] = useState<ChartCore | null>(null);
  const [feedState, setFeedState] = useState<FeedState>({ status: 'loading' });
  const [hovered, setHovered] = useState<Bar | null>(null);
  const [last, setLast] = useState<{ bar: Bar; prev?: Bar } | null>(null);
  const { ticker, interval, seriesKind, theme } = useWorkspace();
  const symbol = useSymbol(ticker);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const c = createChartCore(el, { theme: themeFromCss(el) });
    const off = c.onCrosshairBar(setHovered);
    setChart(c);
    return () => {
      off();
      c.destroy();
      setChart(null);
    };
  }, []);

  // One feed per chart + ticker + interval.
  useEffect(() => {
    if (!chart) return;
    const rt = getRealtime();
    let latest: Bar[] = [];
    const track = {
      setBars: (bars: readonly Bar[]) => {
        latest = bars.slice(-2);
        setLast(latest.length ? { bar: latest.at(-1)!, prev: latest.at(-2) } : null);
        chart.setBars(bars);
      },
      prependBars: (bars: readonly Bar[]) => chart.prependBars(bars),
      updateBar: (bar: Bar) => {
        const tail = latest.at(-1);
        if (tail && bar.time > tail.time) latest = [tail, bar];
        else latest = [...latest.slice(0, -1), bar];
        setLast({ bar, prev: latest.length > 1 ? latest[0] : undefined });
        chart.updateBar(bar);
      },
      fitContent: () => chart.fitContent(),
      onNearStart: (cb: () => void) => chart.onNearStart(cb),
    };
    const feed = new ChartFeed(
      track,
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
    if (symbol.data) chart?.setPricePrecision(symbol.data.pricePrecision);
  }, [chart, symbol.data]);

  useEffect(() => {
    const el = containerRef.current;
    if (el && chart) chart.setTheme(themeFromCss(el));
  }, [chart, theme]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" data-testid="chart" />
      <Legend
        ticker={ticker}
        interval={interval}
        name={symbol.data?.name}
        precision={symbol.data?.pricePrecision ?? 2}
        bar={hovered ?? last?.bar ?? null}
        prev={hovered ? undefined : last?.prev}
      />
      {feedState.status === 'loading' && (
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
