import type { Bar } from './core';

/** A quiet second: flat at the previous close, no volume. */
export function flatBar(time: number, close: number): Bar {
  return { time, open: close, high: close, low: close, close, volume: 0 };
}

/** Flat bars for every whole second in `[start, end)`. */
export function flatBars(close: number, start: number, end: number): Bar[] {
  const out: Bar[] = [];
  for (let t = start; t < end; t++) out.push(flatBar(t, close));
  return out;
}

export interface DensifyOptions {
  /** Window start (inclusive, whole seconds). */
  from: number;
  /** Window end (exclusive, whole seconds). */
  to: number;
  /**
   * Close of the last real bar before `from`. Without it the series starts at the first
   * real bar: there is no price to carry for seconds before the symbol's first trade.
   */
  seedClose?: number | null;
}

/**
 * Turn sparse trade-built 1s bars (a second without a trade has no row) into a continuous
 * series over `[from, to)`: quiet seconds become flat candles at the previous close with
 * zero volume. Real bars pass through untouched; input must be ascending and in the window.
 * Pure and bounded by the window length — callers size the window, not the data.
 */
export function densifyBars(bars: readonly Bar[], { from, to, seedClose = null }: DensifyOptions): Bar[] {
  const out: Bar[] = [];
  let prev = seedClose;
  let cursor = from;
  for (const b of bars) {
    if (b.time < cursor && prev !== null) continue; // duplicate / out-of-window: keep the first
    if (prev !== null) for (let t = cursor; t < b.time; t++) out.push(flatBar(t, prev));
    out.push(b);
    prev = b.close;
    cursor = b.time + 1;
  }
  if (prev !== null) for (let t = cursor; t < to; t++) out.push(flatBar(t, prev));
  return out;
}
