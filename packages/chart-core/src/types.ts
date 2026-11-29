import type { Bar } from '@repo/types';

export type SeriesKind = 'candles' | 'bars' | 'line' | 'area';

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

/** All theme colors must be rgb()/rgba()/hex — resolve CSS tokens (e.g. oklch) before passing. */

export interface ChartOptions {
  theme: ChartTheme;
  /** Formats axis/crosshair times; data is always UTC seconds. */
  timeZone?: string;
}

/**
 * Renderer-agnostic chart API. App code depends on this, never on the
 * underlying library, so the renderer can be replaced (PLAN.md §3.1).
 */
export interface ChartCore {
  setSeriesKind(kind: SeriesKind): void;
  /** Replace the full history. Bars must be ascending and unique by time. */
  setBars(bars: readonly Bar[]): void;
  /** Update the last bar or append a new one (realtime). */
  updateBar(bar: Bar): void;
  setTheme(theme: ChartTheme): void;
  fitContent(): void;
  destroy(): void;
}
