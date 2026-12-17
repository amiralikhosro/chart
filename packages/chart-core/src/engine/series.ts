import { priceFormatter, type PriceFormatter } from './format';

export type SeriesType = 'candles' | 'bars' | 'line' | 'area' | 'baseline' | 'histogram';

export interface SeriesOptions {
  upColor: string;
  downColor: string;
  /** Candles: body fill on/off (off = outlines carry the candle). */
  bodyVisible: boolean;
  borderVisible: boolean;
  wickVisible: boolean;
  /** Override colors of candle outlines (default: the body colors). */
  borderUpColor?: string;
  borderDownColor?: string;
  /** Rising candle bodies left hollow (outline only). */
  hollowUp: boolean;
  /** Line, area, histogram default color. */
  color: string;
  lineWidth: number;
  step: boolean;
  pointMarkers: boolean;
  areaTop: string;
  areaBottom: string;
  /** Baseline level (price). */
  baseValue: number;
  /** Price-axis tag with the last value. */
  lastValueVisible: boolean;
  /** Dashed line across the pane at the last value. */
  lastPriceLine: boolean;
  /** Draws nothing (still scales / labels if asked). */
  visible: boolean;
}

export const DEFAULT_SERIES_OPTIONS: SeriesOptions = {
  upColor: '#22ab94',
  downColor: '#f23645',
  bodyVisible: true,
  borderVisible: false,
  wickVisible: true,
  hollowUp: false,
  color: '#2962ff',
  lineWidth: 2,
  step: false,
  pointMarkers: false,
  areaTop: 'rgba(41, 98, 255, 0.3)',
  areaBottom: 'rgba(41, 98, 255, 0)',
  baseValue: 0,
  lastValueVisible: true,
  lastPriceLine: false,
  visible: true,
};

export interface SeriesPriceLine {
  price: number;
  color: string;
  width: number;
  dashed: boolean;
  title: string;
  axisLabel: boolean;
}

export interface SeriesMarker {
  index: number;
  position: 'aboveBar' | 'belowBar' | 'inBar';
  shape: 'arrowUp' | 'arrowDown' | 'circle' | 'square';
  color: string;
  text?: string;
}

/** Index-aligned series data: element i belongs to bar i of the chart. NaN = no value. */
export class Series {
  options: SeriesOptions;
  open: number[] = [];
  high: number[] = [];
  low: number[] = [];
  /** Close (OHLC types) or the value (line types). */
  close: number[] = [];
  colors: (string | undefined)[] | null = null;
  priceLines: SeriesPriceLine[] = [];
  markers: SeriesMarker[] = [];
  format: PriceFormatter = priceFormatter(2);
  /** Histograms grow from zero, so zero is kept in view. */
  readonly ohlc: boolean;

  constructor(
    readonly type: SeriesType,
    options: Partial<SeriesOptions> = {},
  ) {
    this.options = { ...DEFAULT_SERIES_OPTIONS, ...options };
    this.ohlc = type === 'candles' || type === 'bars';
  }

  get length(): number {
    return this.close.length;
  }

  setOhlc(bars: readonly { open: number; high: number; low: number; close: number }[]): void {
    const n = bars.length;
    this.open = new Array<number>(n);
    this.high = new Array<number>(n);
    this.low = new Array<number>(n);
    this.close = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const b = bars[i]!;
      this.open[i] = b.open;
      this.high[i] = b.high;
      this.low[i] = b.low;
      this.close[i] = b.close;
    }
  }

  setBarAt(i: number, b: { open: number; high: number; low: number; close: number }): void {
    this.open[i] = b.open;
    this.high[i] = b.high;
    this.low[i] = b.low;
    this.close[i] = b.close;
  }

  setValues(values: ArrayLike<number>, colors?: readonly (string | undefined)[]): void {
    this.close = Array.from(values, (v) => (Number.isFinite(v) ? v : NaN));
    this.colors = colors ? [...colors] : null;
  }

  /** Bars were added (+) or dropped (−) at the start: values stay on their bars. */
  shiftValues(by: number): void {
    if (this.close.length === 0) return;
    const move = <T>(list: T[], empty: T) =>
      by >= 0 ? [...new Array<T>(by).fill(empty), ...list] : list.slice(-by);
    this.close = move(this.close, NaN);
    if (this.colors) this.colors = move(this.colors, undefined);
  }

  setValueAt(i: number, v: number, color?: string): void {
    this.close[i] = Number.isFinite(v) ? v : NaN;
    if (color !== undefined) {
      this.colors ??= [];
      this.colors[i] = color;
    } else if (this.colors) this.colors[i] = undefined;
  }

  /** Last index with a value (the last-value tag), or -1. */
  lastIndex(): number {
    for (let i = this.close.length - 1; i >= 0; i--) if (Number.isFinite(this.close[i]!)) return i;
    return -1;
  }

  /** Lowest/highest price in [from, to]. */
  extent(from: number, to: number): { min: number; max: number } | null {
    let min = Infinity;
    let max = -Infinity;
    const lo = Math.max(0, from);
    const hi = Math.min(this.close.length - 1, to);
    const hasRange = this.ohlc;
    for (let i = lo; i <= hi; i++) {
      if (hasRange) {
        const h = this.high[i]!;
        const l = this.low[i]!;
        if (Number.isFinite(h) && Number.isFinite(l)) {
          if (l < min) min = l;
          if (h > max) max = h;
        }
      } else {
        const v = this.close[i]!;
        if (Number.isFinite(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
    }
    if (this.type === 'histogram' && min <= max) {
      min = Math.min(min, 0);
      max = Math.max(max, 0);
    }
    return min <= max ? { min, max } : null;
  }

  /** Color of bar i: per-point color, else up/down for OHLC, else the series color. */
  colorAt(i: number): string {
    const c = this.colors?.[i];
    if (c) return c;
    if (this.ohlc)
      return this.close[i]! >= this.open[i]! ? this.options.upColor : this.options.downColor;
    if (this.type === 'baseline')
      return this.close[i]! >= this.options.baseValue
        ? this.options.upColor
        : this.options.downColor;
    return this.options.color;
  }
}

/** What a series needs to draw one frame. Coordinates are CSS px within the pane. */
export interface RenderCtx {
  ctx: CanvasRenderingContext2D;
  dpr: number;
  width: number;
  height: number;
  /** Visible index range (inclusive, clamped to the data). */
  from: number;
  to: number;
  spacing: number;
  /** Bitmap y of the pane's top edge (for renderers that draw in device pixels). */
  originY: number;
  x(i: number): number;
  /** y of a price for this series (NaN when not drawable, e.g. ≤ 0 on a log scale). */
  y(price: number): number;
}

/** Rectangles batched per color, filled in bitmap pixels (crisp at any DPR). */
class RectBatch {
  /** null: a transparent color, nothing to draw. */
  private readonly paths = new Map<string, Path2D | null>();
  add(color: string, x: number, y: number, w: number, h: number): void {
    if (w <= 0 || h <= 0) return;
    let p = this.paths.get(color);
    if (p === undefined) {
      p = isTransparent(color) ? null : new Path2D();
      this.paths.set(color, p);
    }
    p?.rect(x, y, w, h);
  }
  fill(ctx: CanvasRenderingContext2D): void {
    for (const [color, p] of this.paths) {
      if (!p) continue;
      ctx.fillStyle = color;
      ctx.fill(p);
    }
  }
}

function isTransparent(color: string): boolean {
  return color === 'transparent' || /rgba\([^)]*,\s*0(\.0*)?\s*\)$/.test(color);
}

export function renderSeries(s: Series, r: RenderCtx): void {
  if (!s.options.visible || r.to < r.from || s.length === 0) return;
  switch (s.type) {
    case 'candles':
      return drawCandles(s, r);
    case 'bars':
      return drawBars(s, r);
    case 'histogram':
      return drawHistogram(s, r);
    case 'area':
      drawArea(s, r);
      return drawLine(s, r);
    case 'baseline':
      return drawBaseline(s, r);
    default:
      return drawLine(s, r);
  }
}

/** Body width (bitmap px) for a bar slot, with the same parity as the wick so both centre. */
function bodyWidth(spacingPx: number, wick: number): number {
  let w = spacingPx >= 4 ? Math.floor(spacingPx * 0.72) : Math.max(1, Math.floor(spacingPx));
  w = Math.max(wick, w);
  if ((w - wick) % 2 !== 0) w -= 1;
  return Math.max(1, w);
}

function drawCandles(s: Series, r: RenderCtx): void {
  const { ctx, dpr } = r;
  const o = s.options;
  const wick = Math.max(1, Math.floor(dpr));
  const bw = bodyWidth(r.spacing * dpr, wick);
  const border = Math.max(1, Math.floor(dpr));
  const bodies = new RectBatch();
  const wicks = new RectBatch();
  const borders = new RectBatch();
  // Thin candles (zoomed far out): bodies and wicks merge, outlines would only add noise.
  const outline = (o.borderVisible || !o.bodyVisible || o.hollowUp) && bw >= 3 * border;
  for (let i = r.from; i <= r.to; i++) {
    const op = s.open[i]!;
    const cl = s.close[i]!;
    const yh = r.y(s.high[i]!);
    const yl = r.y(s.low[i]!);
    const yo = r.y(op);
    const yc = r.y(cl);
    if (!Number.isFinite(yo + yc + yh + yl)) continue;
    const up = cl >= op;
    const color = s.colors?.[i] ?? (up ? o.upColor : o.downColor);
    const borderColor = (up ? o.borderUpColor : o.borderDownColor) ?? color;
    const cx = Math.round(r.x(i) * dpr);
    const top = Math.round(Math.min(yo, yc) * dpr);
    const bottom = Math.max(top + 1, Math.round(Math.max(yo, yc) * dpr));
    const left = cx - Math.floor(bw / 2);
    if (o.wickVisible) {
      const wl = cx - Math.floor(wick / 2);
      const hi = Math.round(Math.min(yh, yl) * dpr);
      const lo = Math.round(Math.max(yh, yl) * dpr);
      // Above and below the body only, so a hollow body stays empty.
      wicks.add(color, wl, hi, wick, top - hi);
      wicks.add(color, wl, bottom, wick, lo - bottom + 1);
    }
    const h = bottom - top;
    const hollow = !o.bodyVisible || (o.hollowUp && up);
    if (outline) {
      if (!hollow) bodies.add(color, left + border, top + border, bw - 2 * border, h - 2 * border);
      borders.add(borderColor, left, top, bw, border);
      borders.add(borderColor, left, bottom - border, bw, border);
      borders.add(borderColor, left, top + border, border, Math.max(0, h - 2 * border));
      borders.add(
        borderColor,
        left + bw - border,
        top + border,
        border,
        Math.max(0, h - 2 * border),
      );
    } else {
      bodies.add(hollow ? borderColor : color, left, top, bw, h);
    }
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, r.originY);
  wicks.fill(ctx);
  bodies.fill(ctx);
  borders.fill(ctx);
  ctx.restore();
}

function drawBars(s: Series, r: RenderCtx): void {
  const { ctx, dpr } = r;
  const o = s.options;
  const line = Math.max(1, Math.floor(Math.min(r.spacing * dpr * 0.18, 2 * dpr)));
  const tick = Math.max(line, Math.floor(r.spacing * dpr * 0.38));
  const batch = new RectBatch();
  for (let i = r.from; i <= r.to; i++) {
    const op = s.open[i]!;
    const cl = s.close[i]!;
    const yo = r.y(op);
    const yc = r.y(cl);
    const yh = r.y(s.high[i]!);
    const yl = r.y(s.low[i]!);
    if (!Number.isFinite(yo + yc + yh + yl)) continue;
    const color = s.colors?.[i] ?? (cl >= op ? o.upColor : o.downColor);
    const cx = Math.round(r.x(i) * dpr);
    const left = cx - Math.floor(line / 2);
    const hi = Math.round(Math.min(yh, yl) * dpr);
    const lo = Math.round(Math.max(yh, yl) * dpr);
    batch.add(color, left, hi, line, Math.max(1, lo - hi + 1));
    if (tick > line) {
      const half = Math.floor(line / 2);
      batch.add(color, left - tick + line, Math.round(yo * dpr) - half, tick - line, line);
      batch.add(color, left + line, Math.round(yc * dpr) - half, tick - line, line);
    }
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, r.originY);
  batch.fill(ctx);
  ctx.restore();
}

function drawHistogram(s: Series, r: RenderCtx): void {
  const { ctx, dpr } = r;
  const y0 = r.y(0);
  const base = Number.isFinite(y0) ? Math.round(y0 * dpr) : Math.round(r.height * dpr);
  const sp = r.spacing * dpr;
  const w = sp >= 3 ? Math.max(1, Math.floor(sp * 0.8)) : Math.max(1, Math.ceil(sp));
  const batch = new RectBatch();
  for (let i = r.from; i <= r.to; i++) {
    const v = s.close[i]!;
    const y = r.y(v);
    if (!Number.isFinite(y)) continue;
    const cx = Math.round(r.x(i) * dpr);
    const yy = Math.round(y * dpr);
    const top = Math.min(yy, base);
    batch.add(
      s.colors?.[i] ?? s.options.color,
      cx - Math.floor(w / 2),
      top,
      w,
      Math.max(1, Math.abs(base - yy)),
    );
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, r.originY);
  batch.fill(ctx);
  ctx.restore();
}

/**
 * Line through the values; NaN breaks it (no bridge across gaps). With per-point colors each
 * segment takes the color of the point it starts at.
 */
function drawLine(s: Series, r: RenderCtx): void {
  const { ctx } = r;
  const o = s.options;
  const paths = new Map<string, Path2D>();
  const pathFor = (c: string) => {
    let p = paths.get(c);
    if (!p) {
      p = new Path2D();
      paths.set(c, p);
    }
    return p;
  };
  // One point either side of the window so lines run off the edges instead of stopping short.
  const from = Math.max(0, r.from - 1);
  const to = Math.min(s.length - 1, r.to + 1);
  let prev: { x: number; y: number; c: string } | null = null;
  const single = !s.colors;
  const main = single ? pathFor(o.color) : null;
  for (let i = from; i <= to; i++) {
    const y = r.y(s.close[i]!);
    if (!Number.isFinite(y)) {
      prev = null;
      continue;
    }
    const x = r.x(i);
    const c = single ? o.color : s.colorAt(i);
    if (prev) {
      const p = main ?? pathFor(prev.c);
      if (!main) p.moveTo(prev.x, prev.y);
      if (o.step) {
        p.lineTo(x, prev.y);
        p.lineTo(x, y);
      } else p.lineTo(x, y);
    } else if (main) main.moveTo(x, y);
    else if (i === to || !Number.isFinite(s.close[i + 1]!)) {
      // An isolated point: a dot, or it would be invisible.
      pathFor(c).moveTo(x, y);
      pathFor(c).lineTo(x + 0.01, y);
    }
    prev = { x, y, c };
  }
  ctx.save();
  ctx.lineWidth = o.lineWidth;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const [c, p] of paths) {
    if (isTransparent(c)) continue;
    ctx.strokeStyle = c;
    ctx.stroke(p);
  }
  if (o.pointMarkers && r.spacing >= 4) {
    for (let i = r.from; i <= r.to; i++) {
      const y = r.y(s.close[i]!);
      if (!Number.isFinite(y)) continue;
      ctx.fillStyle = s.colorAt(i);
      ctx.beginPath();
      ctx.arc(r.x(i), y, Math.min(3, r.spacing / 3), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/** The value path of a line-type series as polygons per unbroken run (for fills). */
function runs(s: Series, r: RenderCtx): { x: number; y: number }[][] {
  const out: { x: number; y: number }[][] = [];
  let cur: { x: number; y: number }[] = [];
  const from = Math.max(0, r.from - 1);
  const to = Math.min(s.length - 1, r.to + 1);
  for (let i = from; i <= to; i++) {
    const y = r.y(s.close[i]!);
    if (!Number.isFinite(y)) {
      if (cur.length) out.push(cur);
      cur = [];
      continue;
    }
    const x = r.x(i);
    const prev = cur[cur.length - 1];
    if (s.options.step && prev) cur.push({ x, y: prev.y });
    cur.push({ x, y });
  }
  if (cur.length) out.push(cur);
  return out;
}

function drawArea(s: Series, r: RenderCtx): void {
  const { ctx } = r;
  const g = ctx.createLinearGradient(0, 0, 0, r.height);
  g.addColorStop(0, s.options.areaTop);
  g.addColorStop(1, s.options.areaBottom);
  ctx.save();
  ctx.fillStyle = g;
  for (const run of runs(s, r)) {
    if (run.length < 2) continue;
    ctx.beginPath();
    ctx.moveTo(run[0]!.x, r.height);
    for (const p of run) ctx.lineTo(p.x, p.y);
    ctx.lineTo(run[run.length - 1]!.x, r.height);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawBaseline(s: Series, r: RenderCtx): void {
  const { ctx } = r;
  const o = s.options;
  const by = r.y(o.baseValue);
  const base = Number.isFinite(by) ? Math.min(r.height, Math.max(0, by)) : r.height / 2;
  const all = runs(s, r);
  const half = (top: boolean) => {
    ctx.save();
    ctx.beginPath();
    if (top) ctx.rect(0, 0, r.width, base);
    else ctx.rect(0, base, r.width, r.height - base);
    ctx.clip();
    const lineColor = top ? o.upColor : o.downColor;
    const g = ctx.createLinearGradient(0, top ? 0 : base, 0, top ? base : r.height);
    g.addColorStop(0, withAlpha(lineColor, top ? 0.28 : 0.05));
    g.addColorStop(1, withAlpha(lineColor, top ? 0.05 : 0.28));
    ctx.fillStyle = g;
    for (const run of all) {
      if (run.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(run[0]!.x, base);
      for (const p of run) ctx.lineTo(p.x, p.y);
      ctx.lineTo(run[run.length - 1]!.x, base);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = o.lineWidth;
    ctx.lineJoin = 'round';
    for (const run of all) {
      ctx.beginPath();
      run.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
    }
    ctx.restore();
  };
  half(true);
  half(false);
  ctx.save();
  ctx.strokeStyle = withAlpha(o.color, 0.5);
  ctx.setLineDash([2, 3]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(base) + 0.5);
  ctx.lineTo(r.width, Math.round(base) + 0.5);
  ctx.stroke();
  ctx.restore();
}

/** Markers above/below/in their bars; markers on the same bar and side stack outward. */
export function renderMarkers(s: Series, r: RenderCtx, font: string): void {
  if (s.markers.length === 0) return;
  const { ctx } = r;
  const size = Math.max(7, Math.min(13, r.spacing * 0.9));
  const stack = new Map<string, number>();
  ctx.save();
  ctx.font = font;
  ctx.textAlign = 'center';
  for (const m of s.markers) {
    if (m.index < r.from - 1 || m.index > r.to + 1 || m.index >= s.length) continue;
    const x = r.x(m.index);
    const hi = r.y(s.ohlc ? s.high[m.index]! : s.close[m.index]!);
    const lo = r.y(s.ohlc ? s.low[m.index]! : s.close[m.index]!);
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) continue;
    const key = `${m.index}:${m.position}`;
    const k = stack.get(key) ?? 0;
    stack.set(key, k + 1);
    const gap = 4 + k * (size + 14);
    const above = m.position === 'aboveBar';
    const cy =
      m.position === 'inBar'
        ? r.y(s.close[m.index]!)
        : above
          ? Math.min(hi, lo) - gap - size / 2
          : Math.max(hi, lo) + gap + size / 2;
    ctx.fillStyle = m.color;
    ctx.beginPath();
    const h = size / 2;
    switch (m.shape) {
      case 'arrowUp':
        ctx.moveTo(x, cy - h);
        ctx.lineTo(x + h, cy + h * 0.2);
        ctx.lineTo(x + h * 0.4, cy + h * 0.2);
        ctx.lineTo(x + h * 0.4, cy + h);
        ctx.lineTo(x - h * 0.4, cy + h);
        ctx.lineTo(x - h * 0.4, cy + h * 0.2);
        ctx.lineTo(x - h, cy + h * 0.2);
        break;
      case 'arrowDown':
        ctx.moveTo(x, cy + h);
        ctx.lineTo(x + h, cy - h * 0.2);
        ctx.lineTo(x + h * 0.4, cy - h * 0.2);
        ctx.lineTo(x + h * 0.4, cy - h);
        ctx.lineTo(x - h * 0.4, cy - h);
        ctx.lineTo(x - h * 0.4, cy - h * 0.2);
        ctx.lineTo(x - h, cy - h * 0.2);
        break;
      case 'circle':
        ctx.arc(x, cy, h * 0.8, 0, Math.PI * 2);
        break;
      case 'square':
        ctx.rect(x - h * 0.75, cy - h * 0.75, h * 1.5, h * 1.5);
        break;
    }
    ctx.closePath();
    ctx.fill();
    if (m.text) {
      ctx.textBaseline = above ? 'bottom' : 'top';
      ctx.fillText(m.text, x, above ? cy - h - 2 : cy + h + 2);
    }
  }
  ctx.restore();
}

/** `rgba(r, g, b, a)` / `rgb(...)` / `#rrggbb` with a new alpha. */
export function withAlpha(color: string, alpha: number): string {
  const m = color.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const [r, g, b] = m[1]!.split(/[,\s/]+/).filter(Boolean);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const h = color.match(/^#([0-9a-f]{6})/i);
  if (h) {
    const n = parseInt(h[1]!, 16);
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  return color;
}
