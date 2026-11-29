import type { Bar } from '@repo/types';

export type SeriesKind = 'candles' | 'bars' | 'line' | 'area';

/** All theme colors must be rgb()/rgba()/hex — resolve CSS tokens (e.g. oklch) before passing. */
export interface ChartTheme {
  background: string;
  text: string;
  grid: string;
  up: string;
  down: string;
  line: string;
  areaTop: string;
  areaBottom: string;
}

export interface ChartOptions {
  theme: ChartTheme;
  /** Formats axis/crosshair times; data is always UTC seconds. */
  timeZone?: string;
}

export type Unsubscribe = () => void;

/**
 * Renderer-agnostic chart API. App code depends on this, never on the
 * underlying library, so the renderer can be replaced (PLAN.md §3.1).
 */
export interface ChartCore {
  setSeriesKind(kind: SeriesKind): void;
  /** Replace the full history. Bars must be ascending and unique by time. */
  setBars(bars: readonly Bar[]): void;
  /** Prepend older history while keeping the visible range where the user left it. */
  prependBars(bars: readonly Bar[]): void;
  /** Update the last bar or append a new one (realtime). Older bars are ignored. */
  updateBar(bar: Bar): void;
  setPricePrecision(precision: number): void;
  setTheme(theme: ChartTheme): void;
  fitContent(): void;
  /** Called when fewer than `threshold` bars remain left of the viewport (history paging). */
  onNearStart(callback: () => void, threshold?: number): Unsubscribe;
  /** Bar under the crosshair, or null when the pointer leaves the chart. */
  onCrosshairBar(callback: (bar: Bar | null) => void): Unsubscribe;
  destroy(): void;
}
