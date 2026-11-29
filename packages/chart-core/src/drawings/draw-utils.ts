import type { Px, Rect } from './geometry';
import type { ProfileData } from '../profile-layer';
import type { BoxAxes } from './box-handles';
import { clipLine } from './geometry';
import type { Drawing, DrawingPoint, DrawingStyle, ToolId } from './model';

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
}

export interface HitContext {
  pts: Px[];
  p: Px;
  rect: Rect;
  tol: number;
  drawing: Pick<Drawing, 'text' | 'options'>;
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
  ctx.strokeStyle = style.color;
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
  ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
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
    ctx.fillStyle = c.style.color;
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

/** The enabled levels of a Fib/Gann tool: the drawing's own, else the tool's defaults. */
export function levelsOf(
  c: WithOptions,
  defaults: readonly number[],
): { value: number; color?: string }[] {
  const own = c.drawing.options?.levels;
  return own
    ? own.filter((l) => l.enabled && Number.isFinite(l.value))
    : defaults.map((value) => ({ value }));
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
    font: `${px}px ui-sans-serif, system-ui, sans-serif`,
    color: c.drawing.options?.textColor ?? c.style.color,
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
