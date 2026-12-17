/**
 * Price axis math: value transforms (normal / log / percent / indexed), the visible range,
 * value <-> pixel mapping and tick selection. Pure (no DOM), unit-tested.
 */

export type ScaleMode = 'normal' | 'log' | 'percent' | 'indexed';

export interface Margins {
  /** Share of the pane height kept free above / below the data (0..0.5). */
  top: number;
  bottom: number;
}

/** A value in the scale's working space (log10 for log scales, % for percent, …). */
export function toScaleSpace(mode: ScaleMode, price: number, base: number): number {
  switch (mode) {
    case 'log':
      return price > 0 ? Math.log10(price) : NaN;
    case 'percent':
      return base ? ((price - base) / Math.abs(base)) * 100 : NaN;
    case 'indexed':
      return base ? (price / base) * 100 : NaN;
    default:
      return price;
  }
}

export function fromScaleSpace(mode: ScaleMode, v: number, base: number): number {
  switch (mode) {
    case 'log':
      return 10 ** v;
    case 'percent':
      return base + (v / 100) * Math.abs(base);
    case 'indexed':
      return (v / 100) * base;
    default:
      return v;
  }
}

export class PriceScale {
  mode: ScaleMode = 'normal';
  invert = false;
  /** Follows the visible data; off after the user zooms or pans the axis. */
  autoScale = true;
  margins: Margins;
  /** Visible range in scale space (min < max), null before any data. */
  range: { min: number; max: number } | null = null;
  height = 0;

  constructor(margins: Margins) {
    this.margins = margins;
  }

  /** Forget a manual zoom or pan; the next data sets the range. */
  reset(): void {
    this.autoScale = true;
    this.range = null;
  }

  /** Sets the range from data extremes (scale space), leaving the margins free. */
  fit(min: number, max: number): void {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return;
    // Relative to the price: coins trade down to 1e-15, where a fixed epsilon would call a
    // real range flat.
    if (max - min <= Math.max(1e-18, 1e-12 * Math.abs(max))) {
      const pad = Math.abs(max) * 0.01 || 1;
      min -= pad;
      max += pad;
    }
    const { top, bottom } = this.margins;
    const inner = Math.max(0.05, 1 - top - bottom);
    const span = (max - min) / inner;
    this.range = { min: min - span * bottom, max: max + span * top };
  }

  /** Pixel y of a scale-space value (any finite input, also outside the range). */
  toY(v: number): number {
    const r = this.range;
    if (!r || !Number.isFinite(v)) return NaN;
    const k = (v - r.min) / (r.max - r.min);
    return this.invert ? k * this.height : (1 - k) * this.height;
  }

  fromY(y: number): number {
    const r = this.range;
    if (!r || this.height <= 0) return NaN;
    const k = this.invert ? y / this.height : 1 - y / this.height;
    return r.min + k * (r.max - r.min);
  }

  /** Zoom the range around a pixel (factor > 1 zooms out). Turns autoscale off. */
  zoom(factor: number, anchorY: number): void {
    const r = this.range;
    if (!r) return;
    const anchor = this.fromY(anchorY);
    const f = Math.min(10, Math.max(0.1, factor));
    this.range = { min: anchor - (anchor - r.min) * f, max: anchor + (r.max - anchor) * f };
    this.autoScale = false;
  }

  /** Move the range by a pixel delta (drag down = see higher prices). Turns autoscale off. */
  pan(dy: number): void {
    const r = this.range;
    if (!r || this.height <= 0) return;
    const dv = ((r.max - r.min) * dy) / this.height;
    const s = this.invert ? -1 : 1;
    this.range = { min: r.min + s * dv, max: r.max + s * dv };
    this.autoScale = false;
  }
}

/** Steps of the form {1, 2, 2.5, 5} × 10^k. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = 10 ** exp;
  const f = raw / base;
  const m = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return m * base;
}

/**
 * Tick values (in price, not scale space) roughly `spacing` px apart. Linear spaces get one
 * even step; log scales pick a nice step per local region, so labels stay round numbers
 * across decades.
 */
export function priceTicks(
  scale: PriceScale,
  base: number,
  spacing = 34,
  minStep = 0,
): { price: number; y: number }[] {
  const r = scale.range;
  const h = scale.height;
  if (!r || h <= 0) return [];
  const out: { price: number; y: number }[] = [];
  if (scale.mode !== 'log') {
    // Even steps in scale space: percent / indexed labels are round in their own units.
    const step = Math.max(niceStep(((r.max - r.min) * spacing) / h), minStep || 0);
    const first = Math.ceil(r.min / step) * step;
    for (let v = first, i = 0; v <= r.max && i < 200; i++, v = first + i * step) {
      const y = scale.toY(v);
      out.push({ price: fromScaleSpace(scale.mode, roundTo(v, step), base), y });
    }
    return out;
  }
  let lastY = Infinity;
  const seen = new Set<number>();
  for (let y = h; y >= 0; y -= spacing / 2) {
    const p = fromScaleSpace('log', scale.fromY(y), base);
    const p2 = fromScaleSpace('log', scale.fromY(y - spacing), base);
    const step = Math.max(niceStep(Math.abs(p2 - p)), minStep || 0);
    const v = roundTo(Math.round(p / step) * step, step);
    if (!(v > 0) || seen.has(v)) continue;
    const yy = scale.toY(Math.log10(v));
    if (yy < 0 || yy > h || Math.abs(lastY - yy) < spacing * 0.8) continue;
    seen.add(v);
    lastY = yy;
    out.push({ price: v, y: yy });
  }
  return out;
}

/** Strips float noise (0.30000000000000004 → 0.3) at the precision of `step`. */
function roundTo(v: number, step: number): number {
  const decimals = Math.max(0, Math.min(20, -Math.floor(Math.log10(step)) + 2));
  return Number(v.toFixed(decimals));
}
