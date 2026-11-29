import type { Px, Rect } from './geometry';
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
  drawing: Pick<Drawing, 'text'>;
  formatPrice(price: number): string;
  /** Bars between two logical positions, for measurement labels. */
  barsBetween(a: DrawingPoint, b: DrawingPoint): number;
  /** Pane y of a price (scale-aware: log, percent), null when off-scale. */
  priceToY(price: number): number | null;
  /** Shared semi-transparent fill colors. */
  colors: { up: string; down: string; text: string; labelBg: string };
}

export interface HitContext {
  pts: Px[];
  p: Px;
  rect: Rect;
  tol: number;
  drawing: Pick<Drawing, 'text'>;
  data: DrawingPoint[];
  priceToY(price: number): number | null;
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
