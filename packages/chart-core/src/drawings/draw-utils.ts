import type { Px, Rect } from './geometry';
import type { ProfileData } from '../profile-layer';
import type { BoxAxes } from './box-handles';
import { clipLine } from './geometry';
import type { Drawing, DrawingOptions, DrawingPoint, DrawingStyle, ToolId } from './model';
import { chartFont } from '../font';

export type ToolGroup =
  | 'lines'
  | 'pitchforks'
  | 'shapes'
  | 'fibonacci'
  | 'gann'
  | 'patterns'
  | 'measure'
  | 'positions'
  | 'annotation';

export interface DrawContext {
  ctx: CanvasRenderingContext2D;
  /** Screen points (CSS px, pane-relative), one per data point (may include a preview). */
  pts: Px[];
  /** Data-space points matching `pts`. */
  data: DrawingPoint[];
  rect: Rect;
  style: DrawingStyle;
  drawing: Pick<Drawing, 'text' | 'options'>;
  formatPrice(price: number): string;
  /** Bars between two logical positions, for measurement labels. */
  barsBetween(a: DrawingPoint, b: DrawingPoint): number;
  /** Pane y of a price (scale-aware: log, percent), null when off-scale. */
  priceToY(price: number): number | null;
  /** Shared semi-transparent fill colors. */
  colors: { up: string; down: string; text: string; labelBg: string };
  /** Volume profile of the bars between two times (fixed range tools), when available. */
  profile?(from: number, to: number): ProfileData | null;
  /**
   * True while this drawing is selected or being placed. Position tools use it to keep
   * R:R / sizing labels off until the user focuses the drawing.
   */
  focused?: boolean;
}

export interface HitContext {
  pts: Px[];
  p: Px;
  rect: Rect;
  tol: number;
  drawing: Pick<Drawing, 'text' | 'options'> & { style?: DrawingStyle };
  data: DrawingPoint[];
  priceToY(price: number): number | null;
  profile?(from: number, to: number): ProfileData | null;
}

export interface ToolDef {
  id: ToolId;
  label: string;
  group: ToolGroup;
  /** Clicks needed to create it. */
  clicks: number;
  draw(c: DrawContext): void;
  hit(h: HitContext): boolean;
  /** Derive extra points after creation (e.g. a position's stop). */
  complete?(points: DrawingPoint[]): DrawingPoint[];
  /** Keep dependent coordinates consistent while an anchor is dragged. */
  constrain?(points: DrawingPoint[], anchor: number): DrawingPoint[];
  /** Drawn by dragging (press, move, release); `clicks` is then ignored. */
  freehand?: boolean;
  /**
   * Any number of points (`clicks` is the minimum): a click adds a vertex; double-click or
   * Enter finishes. Capped at `maxPoints`.
   */
  open?: { maxPoints: number };
  /** Holding Shift while placing/dragging a point locks it horizontal to its neighbour. */
  shiftLock?: boolean;
  /** The drawing carries editable text, starting with this. */
  defaultText?: string;
  /** Per-point drag handles (default true). */
  anchors?: boolean;
  /**
   * A two-point box: resize from corner and edge handles (`'xy'`) or from the left/right
   * edges only (`'x'`) instead of the two point handles.
   */
  box?: BoxAxes;
}

// ---------------------------------------------------------------- drawing helpers

export function stroke(ctx: CanvasRenderingContext2D, style: DrawingStyle) {
  ctx.strokeStyle = styleColor(style);
  ctx.lineWidth = style.width;
  ctx.lineCap = 'butt';
  const w = style.width;
  ctx.setLineDash(
    style.dash === 'dashed' ? [4 * w, 3 * w] : style.dash === 'dotted' ? [w, 2 * w] : [],
  );
}

export function line(ctx: CanvasRenderingContext2D, a: Px, b: Px) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

export function segmentTo(c: DrawContext, a: Px, b: Px, extendStart: boolean, extendEnd: boolean) {
  const seg = clipLine(a, b, c.rect, extendStart, extendEnd);
  if (seg) line(c.ctx, seg[0], seg[1]);
}

export function label(
  c: DrawContext,
  text: string,
  x: number,
  y: number,
  align: CanvasTextAlign = 'left',
  bg = true,
) {
  const { ctx } = c;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = chartFont(12);
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  if (bg) {
    const w = ctx.measureText(text).width + 8;
    const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    ctx.fillStyle = c.colors.labelBg;
    ctx.fillRect(left, y - 9, w, 18);
    ctx.fillStyle = c.colors.text;
    ctx.fillText(text, align === 'left' ? x + 4 : align === 'right' ? x - 4 : x, y);
  } else {
    ctx.fillStyle = styleColor(c.style);
    ctx.fillText(text, x, y);
  }
  ctx.restore();
}

export function withAlpha(color: string, alpha: number): string {
  // Hex (#rgb/#rrggbb) or rgb()/rgba(); anything else is returned unchanged.
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    const n = parseInt(h, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(color);
  if (rgb) {
    const [r, g, b] = rgb[1]!.split(',').map((s) => s.trim());
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return color;
}

/** Line color with the drawing's opacity applied (absent opacity = fully opaque). */
export function styleColor(style: DrawingStyle): string {
  const a = style.opacity;
  return a == null || a >= 1 ? style.color : withAlpha(style.color, a);
}

/**
 * Color of a drawing's text: `textColor` (else `fallback`, else the line color) at
 * `textOpacity`, which follows the line opacity until it is set on its own.
 */
export function textColorOf(
  style: DrawingStyle,
  options: DrawingOptions | undefined,
  fallback: string = style.color,
): string {
  const color = options?.textColor ?? fallback;
  const a = options?.textOpacity ?? style.opacity;
  return a == null || a >= 1 ? color : withAlpha(color, Math.max(0, a));
}

export const pct = (from: number, to: number) => (from === 0 ? 0 : ((to - from) / from) * 100);
export const signed = (n: number, digits = 2) => `${n > 0 ? '+' : ''}${n.toFixed(digits)}`;

/** Polyline through every point. */
export function polyline(ctx: CanvasRenderingContext2D, pts: readonly Px[]) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
  ctx.stroke();
}

/** Ray from `a` in the direction `dir`, clipped to the pane. */
export function rayFrom(c: DrawContext, a: Px, dir: Px) {
  segmentTo(c, a, { x: a.x + dir.x, y: a.y + dir.y }, false, true);
}

export function fillPolygon(ctx: CanvasRenderingContext2D, pts: readonly Px[], color: string) {
  if (pts.length < 3) return;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
  ctx.closePath();
  ctx.fill();
}

// ---------------------------------------------------------------- per-drawing options

type WithOptions = { drawing: Pick<Drawing, 'text' | 'options'> };

/** Fill for shapes: the drawing's fill color/opacity, else the line color at `alpha`. */
export function fillOf(c: DrawContext, alpha: number): string {
  const o = c.drawing.options;
  return withAlpha(o?.fillColor ?? c.style.color, o?.fillOpacity ?? alpha);
}

/** Labels are on unless the drawing turned them off. */
export function labelsOn(c: WithOptions): boolean {
  return c.drawing.options?.showLabels !== false;
}

/**
 * Prices inside labels are on unless the drawing turned them off; drawings from before
 * `showPrices` existed follow `showLabels`.
 */
export function pricesOn(c: WithOptions): boolean {
  const o = c.drawing.options;
  return (o?.showPrices ?? o?.showLabels) !== false;
}

/**
 * Point prices on the price scale, independent of the prices drawn on the chart. Unset
 * (older drawings) follows `pricesOn`, so turning prices off there still hides both.
 */
export function axisPricesOn(c: WithOptions): boolean {
  return c.drawing.options?.showAxisPrices ?? pricesOn(c);
}

/** A Fib level as label text: the ratio (0.618), or a percentage (61.8%) when asked for. */
export function levelText(c: WithOptions, value: number): string {
  return c.drawing.options?.levelsAsPercent ? `${+(value * 100).toFixed(2)}%` : String(value);
}

/** The Fib trend line (the dotted line between the points) is on unless turned off. */
export function trendLineOn(c: WithOptions): boolean {
  return c.drawing.options?.showTrendLine !== false;
}

/** Position size from the risk inputs; null until an account size or a quantity is set. */
export interface PositionSizing {
  quantity: number;
  riskAmount: number;
  rewardAmount: number;
  /** Risk as % of the account; null without an account size. */
  riskOfAccount: number | null;
}

export const DEFAULT_RISK_PERCENT = 1;

export function positionSizing(
  entry: number,
  target: number,
  stop: number,
  o: { accountSize?: number; riskPercent?: number; quantity?: number } | undefined,
): PositionSizing | null {
  const account = o?.accountSize && o.accountSize > 0 ? o.accountSize : null;
  const fixed = o?.quantity && o.quantity > 0 ? o.quantity : null;
  const dist = Math.abs(entry - stop);
  if ((!account && !fixed) || dist === 0) return null;
  const quantity = fixed ?? (account! * (o?.riskPercent ?? DEFAULT_RISK_PERCENT)) / 100 / dist;
  const riskAmount = quantity * dist;
  return {
    quantity,
    riskAmount,
    rewardAmount: quantity * Math.abs(target - entry),
    riskOfAccount: account ? (riskAmount / account) * 100 : null,
  };
}

/** Money / quantity text for position labels (no currency: the quote asset varies). */
export function formatAmount(n: number, digits = 2): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

/** Screen sides a Fib tool's levels are extended to (never by default). */
export function extendSides(c: WithOptions): { left: boolean; right: boolean } {
  const o = c.drawing.options;
  return { left: o?.extendLeft === true, right: o?.extendRight === true };
}

/** A Fib/Gann level as drawn: its ratio, line color and whether its band is filled. */
export interface DrawnLevel {
  value: number;
  color?: string | undefined;
  fill: boolean;
}

/**
 * The bands of a Fib background: each filled level paints the band between itself and the
 * next lower enabled level (by value, whatever order the levels are listed in), in its own
 * color. Pure so every Fib tool shares one rule.
 */
export function levelBands<T extends DrawnLevel>(levels: readonly T[]): { from: T; to: T }[] {
  const sorted = [...levels].sort((a, b) => a.value - b.value);
  const out: { from: T; to: T }[] = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.fill) out.push({ from: sorted[i - 1]!, to: sorted[i]! });
  }
  return out;
}

/** Fill of a Fib band: the upper level's color at the drawing's opacity (10% by default). */
export function bandFill(c: WithOptions & { style: DrawingStyle }, level: DrawnLevel): string {
  return withAlpha(level.color ?? c.style.color, c.drawing.options?.fillOpacity ?? 0.1);
}

/**
 * Fib background: horizontal bands between levels that turned their background on. Draw it
 * before the lines.
 */
export function fillLevelBands(
  c: DrawContext,
  rows: readonly (DrawnLevel & { y: number })[],
  left: number,
  right: number,
) {
  if (right <= left) return;
  for (const { from, to } of levelBands(rows)) {
    c.ctx.fillStyle = bandFill(c, to);
    c.ctx.fillRect(left, Math.min(from.y, to.y), right - left, Math.abs(to.y - from.y));
  }
}

/** The enabled levels of a Fib/Gann tool: the drawing's own, else the tool's defaults. */
export function levelsOf(c: WithOptions, defaults: readonly number[]): DrawnLevel[] {
  const o = c.drawing.options;
  const fill = o?.showFill === true;
  return o?.levels
    ? o.levels
        .filter((l) => l.enabled && Number.isFinite(l.value))
        .map((l) => ({ value: l.value, color: l.color, fill: l.fill ?? fill }))
    : defaults.map((value) => ({ value, fill }));
}

/**
 * Extension of a line from `a` to `b`: the tool's default (`start`, `end` = past a / past b)
 * unless the drawing sets left/right explicitly. Left/right are on screen, so they map to
 * start/end by which point is further left.
 */
export function extensionOf(
  c: WithOptions & { pts: Px[] },
  start: boolean,
  end: boolean,
): [boolean, boolean] {
  const o = c.drawing.options;
  if (o?.extendLeft === undefined && o?.extendRight === undefined) return [start, end];
  const [a, b] = c.pts;
  const aIsLeft = !a || !b || a.x <= b.x;
  const left = o?.extendLeft ?? (aIsLeft ? start : end);
  const right = o?.extendRight ?? (aIsLeft ? end : start);
  return aIsLeft ? [left, right] : [right, left];
}

/** Text size and color of text-carrying tools. */
export function textStyle(
  c: DrawContext,
  size = 12,
): { font: string; color: string; size: number } {
  const px = Math.min(48, Math.max(8, c.drawing.options?.fontSize ?? size));
  return {
    size: px,
    font: chartFont(px),
    color: textColorOf(c.style, c.drawing.options),
  };
}

// ---------------------------------------------------------------- text placement

export type HAlign = 'left' | 'center' | 'right';
export type VAlign = 'top' | 'middle' | 'bottom';

/**
 * What text is placed against:
 * - `box`: inside a two-point box (rectangles, ranges)
 * - `outer`: around a many-point drawing's bounds (top/bottom outside it)
 * - `segment`: along a line from its left to its right end, above/on/below it
 * - `point`: around one point (text tool, single-point drawings)
 */
export type TextFrame = 'box' | 'outer' | 'segment' | 'point';

export interface TextPlacement {
  /** x for `fillText` with `align`; y is the middle of the first line. */
  x: number;
  y: number;
  align: CanvasTextAlign;
}

/**
 * Where a block of `lines` lines of `size` px text goes for an alignment. Pure, so the text
 * follows the drawing through moves and resizes (it is placed from the points every draw).
 */
export function placeText(
  frame: TextFrame,
  pts: readonly Px[],
  h: HAlign,
  v: VAlign,
  size: number,
  lines: number,
  gap = 6,
): TextPlacement | null {
  const [a0, b0] = pts;
  if (!a0) return null;
  const lh = size * 1.25;
  const block = (lines - 1) * lh; // first line's middle → last line's middle
  const align: CanvasTextAlign = h === 'left' ? 'left' : h === 'right' ? 'right' : 'center';

  if (frame === 'point' || !b0) {
    const x = h === 'left' ? a0.x - gap : h === 'right' ? a0.x + gap : a0.x;
    const y =
      v === 'top'
        ? a0.y - size * 0.75 - block
        : v === 'bottom'
          ? a0.y + size * 0.75
          : a0.y - block / 2;
    // Left of the point means the text ends there.
    return { x, y, align: h === 'left' ? 'right' : h === 'right' ? 'left' : 'center' };
  }

  if (frame === 'segment') {
    const [a, b] = a0.x <= b0.x ? [a0, b0] : [b0, a0];
    const t = h === 'left' ? 0 : h === 'right' ? 1 : 0.5;
    const x = a.x + (b.x - a.x) * t;
    const lineY = a.y + (b.y - a.y) * t;
    const y =
      v === 'top'
        ? lineY - size * 0.75 - block
        : v === 'bottom'
          ? lineY + size * 0.75
          : lineY - block / 2;
    return { x, y, align };
  }

  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const x = h === 'left' ? left + gap : h === 'right' ? right - gap : (left + right) / 2;
  const inside = frame === 'box';
  const y =
    v === 'top'
      ? inside
        ? top + gap + size / 2
        : top - gap - size / 2 - block
      : v === 'bottom'
        ? inside
          ? bottom - gap - size / 2 - block
          : bottom + gap + size / 2
        : (top + bottom) / 2 - block / 2;
  return { x, y, align };
}
