import type { Bar } from './core';

/** A quiet slot: flat at the previous close, no volume. */
export function flatBar(time: number, close: number): Bar {
  return { time, open: close, high: close, low: close, close, volume: 0 };
}

/** Flat bars for every whole `step` in `[start, end)`. */
export function flatBars(close: number, start: number, end: number, step = 1): Bar[] {
  const out: Bar[] = [];
  for (let t = start; t < end; t += step) out.push(flatBar(t, close));
  return out;
}

export interface DensifyOptions {
  /** Window start (inclusive, UNIX seconds). */
  from: number;
  /** Window end (exclusive, UNIX seconds). */
  to: number;
  /**
   * Close of the last real bar before `from`. Without it the series starts at the first
   * real bar: there is no price to carry for slots before the symbol's first trade.
   */
  seedClose?: number | null;
  /**
   * Slot length in seconds (`1` for 1s bars, `60` for 1m, …). Times must land on the grid
   * `from + k*step`. Default `1`.
   */
  step?: number;
  /** Gaps longer than this (seconds) are missing data, not quiet: they stay empty. */
  maxGap?: number;
}

/** Longest gap that is still filled flat; beyond it a flat line would be an invented price. */
export const maxQuietGap = (step: number): number => Math.max(86_400, 3 * step);

/**
 * Turn sparse bars (a slot without a trade has no row) into a continuous series over
 * `[from, to)`: quiet slots become flat candles at the previous close with zero volume.
 * Real bars pass through untouched; input must be ascending and in the window.
 * Pure and bounded by the window length — callers size the window, not the data.
 */
export function densifyBars(
  bars: readonly Bar[],
  { from, to, seedClose = null, step = 1, maxGap = Infinity }: DensifyOptions,
): Bar[] {
  if (step < 1) return [];
  const out: Bar[] = [];
  let prev = seedClose;
  let cursor = from;
  for (const b of bars) {
    if (b.time < cursor && prev !== null) continue; // duplicate / out-of-window: keep the first
    if (prev !== null && b.time - cursor <= maxGap) {
      for (let t = cursor; t < b.time; t += step) out.push(flatBar(t, prev));
    }
    out.push(b);
    prev = b.close;
    cursor = b.time + step;
  }
  if (prev !== null && to - cursor <= maxGap) {
    for (let t = cursor; t < to; t += step) out.push(flatBar(t, prev));
  }
  return out;
}
