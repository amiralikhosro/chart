'use client';

import { useEffect, useRef } from 'react';
import { createChartCore, type ChartCore, type ChartTheme } from '@repo/chart-core';
import { intervalSeconds } from '@repo/types';
import { resolveColor } from '@/lib/css-color';
import { demoBars } from '@/lib/demo-data';
import { useWorkspace } from '@/lib/store';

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
  const chartRef = useRef<ChartCore | null>(null);
  const { interval, seriesKind, theme } = useWorkspace();

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = createChartCore(el, { theme: themeFromCss(el) });
    chartRef.current = chart;
    return () => {
      chart.destroy();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setBars(demoBars(500, intervalSeconds(interval) ?? 30 * 86_400));
    chart.fitContent();
  }, [interval]);

  useEffect(() => {
    chartRef.current?.setSeriesKind(seriesKind);
  }, [seriesKind]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const el = containerRef.current;
    if (el) chartRef.current?.setTheme(themeFromCss(el));
  }, [theme]);

  return <div ref={containerRef} className="h-full w-full" />;
}
