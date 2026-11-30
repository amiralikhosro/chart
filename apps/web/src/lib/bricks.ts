import type { Bar } from '@repo/types';
import type { Engine } from './engine';
import { toColumns } from './indicators';

/** Chart types that replace the time axis with bricks (computed by the Rust engine). */
export const BRICK_KINDS = ['renko', 'line-break', 'kagi', 'pnf', 'range'] as const;
export type BrickKind = (typeof BRICK_KINDS)[number];

export const isBrickKind = (k: string): k is BrickKind =>
  (BRICK_KINDS as readonly string[]).includes(k);

const ENGINE_KIND: Record<BrickKind, string> = {
  renko: 'renko',
  'line-break': 'line_break',
  kagi: 'kagi',
  pnf: 'pnf',
  range: 'range',
};

export interface BrickParams {
  /** Box (Renko, P&F), reversal (Kagi), range (range bars) or line count (line break). */
  size: number;
  /** P&F reversal in boxes. */
  reversal: number;
}

/** Rounds to two significant digits (a readable box size). */
export function niceSize(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const mag = 10 ** (Math.floor(Math.log10(x)) - 1);
  return Math.round(x / mag) * mag;
}

/**
 * Default parameters, like the usual "ATR(14)" box assignment: the latest 14-period ATR
 * of the source bars, rounded. Fixed for the life of a series so bricks don't shift.
 */
export function autoParams(e: Engine, kind: BrickKind, bars: readonly Bar[]): BrickParams {
  if (kind === 'line-break') return { size: 3, reversal: 3 };
  const c = toColumns(bars);
  const atr = bars.length > 15 ? e.atr(c.high, c.low, c.close, 14).at(-1) : NaN;
  const fallback = (bars.at(-1)?.close ?? 1) * 0.005;
  return { size: niceSize(Number.isFinite(atr) ? atr! : fallback), reversal: 3 };
}

export function toBricks(e: Engine, kind: BrickKind, bars: readonly Bar[], p: BrickParams): Bar[] {
  if (bars.length === 0) return [];
  const c = toColumns(bars);
  const flat = e.bricks(
    ENGINE_KIND[kind],
    c.time,
    c.open,
    c.high,
    c.low,
    c.close,
    c.volume,
    p.size,
    p.reversal,
  );
  const n = flat.length / 6;
  const out: Bar[] = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = {
      time: flat[i]!,
      open: flat[n + i]!,
      high: flat[2 * n + i]!,
      low: flat[3 * n + i]!,
      close: flat[4 * n + i]!,
      volume: flat[5 * n + i]!,
    };
  }
  return out;
}

const same = (a: Bar, b: Bar) =>
  a.time === b.time &&
  a.open === b.open &&
  a.high === b.high &&
  a.low === b.low &&
  a.close === b.close &&
  a.volume === b.volume;

export interface BarTarget {
  setBars(bars: readonly Bar[]): void;
  updateBar(bar: Bar): void;
}

/**
 * Keeps a brick chart in step with its source bars. Bricks depend on the whole history,
 * so every change recomputes them; the chart only gets what changed: tail updates and
 * appends live, a full replace when earlier bricks moved (e.g. older history paged in).
 */
export class BrickView {
  private source: Bar[] = [];
  private shown: Bar[] = [];

  constructor(
    private readonly transform: (source: readonly Bar[]) => Bar[],
    private readonly target: BarTarget,
  ) {}

  get bricks(): readonly Bar[] {
    return this.shown;
  }

  setBars(bars: readonly Bar[]): void {
    this.source = [...bars];
    this.shown = this.transform(this.source);
    this.target.setBars(this.shown);
  }

  prependBars(bars: readonly Bar[]): void {
    const first = this.source[0]?.time ?? Infinity;
    this.source = [...bars.filter((b) => b.time < first), ...this.source];
    this.shown = this.transform(this.source);
    this.target.setBars(this.shown);
  }

  /** Drop oldest source bars and republish bricks (used to cap 1s history). */
  dropOldestSource(count: number): void {
    const n = Math.min(Math.max(0, count), Math.max(0, this.source.length - 1));
    if (n === 0) return;
    this.source = this.source.slice(n);
    this.shown = this.transform(this.source);
    this.target.setBars(this.shown);
  }

  updateBar(bar: Bar): void {
    const tail = this.source.at(-1);
    if (tail && bar.time < tail.time) return;
    if (tail && bar.time === tail.time) this.source[this.source.length - 1] = bar;
    else this.source.push(bar);
    const next = this.transform(this.source);
    const prev = this.shown;
    let i = 0;
    while (i < prev.length && i < next.length && same(prev[i]!, next[i]!)) i++;
    this.shown = next;
    if (i === next.length && i === prev.length) return; // nothing new
    if (i >= prev.length - 1 && next.length >= prev.length) {
      for (let j = i; j < next.length; j++) this.target.updateBar(next[j]!);
    } else {
      this.target.setBars(next);
    }
  }
}
