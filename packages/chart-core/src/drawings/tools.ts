import {
  channelOffset,
  clipLine,
  distToRectBorder,
  distToSegment,
  fibPrices,
  inRect,
  rectFrom,
  type Px,
  type Rect,
} from './geometry';
import type { Drawing, DrawingPoint, DrawingStyle, ToolId } from './model';

export type ToolGroup = 'lines' | 'shapes' | 'fibonacci' | 'measure' | 'positions' | 'annotation';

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
  /** Shared semi-transparent fill colors. */
  colors: { up: string; down: string; text: string; labelBg: string };
}

export interface HitContext {
  pts: Px[];
  p: Px;
  rect: Rect;
  tol: number;
  drawing: Pick<Drawing, 'text'>;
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
}

// ---------------------------------------------------------------- drawing helpers

function stroke(ctx: CanvasRenderingContext2D, style: DrawingStyle) {
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.width;
  ctx.lineCap = 'butt';
  const w = style.width;
  ctx.setLineDash(
    style.dash === 'dashed' ? [4 * w, 3 * w] : style.dash === 'dotted' ? [w, 2 * w] : [],
  );
}

function line(ctx: CanvasRenderingContext2D, a: Px, b: Px) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

function segmentTo(c: DrawContext, a: Px, b: Px, extendStart: boolean, extendEnd: boolean) {
  const seg = clipLine(a, b, c.rect, extendStart, extendEnd);
  if (seg) line(c.ctx, seg[0], seg[1]);
}

function label(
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

function withAlpha(color: string, alpha: number): string {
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

const pct = (from: number, to: number) => (from === 0 ? 0 : ((to - from) / from) * 100);
const signed = (n: number, digits = 2) => `${n > 0 ? '+' : ''}${n.toFixed(digits)}`;

// ---------------------------------------------------------------- tool factories

function lineTool(
  id: ToolId,
  title: string,
  extendStart: boolean,
  extendEnd: boolean,
  arrow = false,
): ToolDef {
  return {
    id,
    label: title,
    group: 'lines',
    clicks: 2,
    draw(c) {
      const [a, b] = c.pts;
      if (!a || !b) return;
      stroke(c.ctx, c.style);
      segmentTo(c, a, b, extendStart, extendEnd);
      if (arrow) {
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const size = 6 + c.style.width * 2;
        c.ctx.setLineDash([]);
        c.ctx.beginPath();
        c.ctx.moveTo(b.x - size * Math.cos(angle - 0.45), b.y - size * Math.sin(angle - 0.45));
        c.ctx.lineTo(b.x, b.y);
        c.ctx.lineTo(b.x - size * Math.cos(angle + 0.45), b.y - size * Math.sin(angle + 0.45));
        c.ctx.stroke();
      }
    },
    hit({ pts: [a, b], p, rect, tol }) {
      if (!a || !b) return false;
      const seg = clipLine(a, b, rect, extendStart, extendEnd);
      return !!seg && distToSegment(p, seg[0], seg[1]) <= tol;
    },
  };
}

function rangeTool(id: ToolId, title: string, showPrice: boolean, showTime: boolean): ToolDef {
  return {
    id,
    label: title,
    group: 'measure',
    clicks: 2,
    draw(c) {
      const [a, b] = c.pts;
      const [da, db] = c.data;
      if (!a || !b || !da || !db) return;
      const r = rectFrom(a, b);
      const up = db.price >= da.price;
      c.ctx.fillStyle = withAlpha(up ? c.colors.up : c.colors.down, 0.15);
      c.ctx.fillRect(r.left, r.top, r.right - r.left, r.bottom - r.top);
      stroke(c.ctx, { ...c.style, dash: 'solid', width: 1 });
      const midX = (r.left + r.right) / 2;
      const midY = (r.top + r.bottom) / 2;
      if (showPrice) line(c.ctx, { x: midX, y: a.y }, { x: midX, y: b.y });
      if (showTime) line(c.ctx, { x: a.x, y: midY }, { x: b.x, y: midY });
      const parts: string[] = [];
      if (showPrice) {
        const diff = db.price - da.price;
        parts.push(
          `${diff < 0 ? '−' : '+'}${c.formatPrice(Math.abs(diff))} (${signed(pct(da.price, db.price))}%)`,
        );
      }
      if (showTime) parts.push(`${c.barsBetween(da, db)} bars`);
      label(c, parts.join(' · '), midX, up ? r.top - 12 : r.bottom + 12, 'center');
    },
    hit: ({ pts: [a, b], p, tol }) => !!a && !!b && inRect(p, rectFrom(a, b), tol),
  };
}

function positionTool(id: 'long-position' | 'short-position', title: string): ToolDef {
  const long = id === 'long-position';
  return {
    id,
    label: title,
    group: 'positions',
    clicks: 2,
    // Click 1: entry. Click 2: target price and the box's right edge. The stop starts
    // at half the target distance on the other side (a 2:1 reward/risk).
    complete([entry, target]) {
      if (!entry || !target) return [];
      const fallback = entry.price * (long ? 1.02 : 0.98);
      const tgt = target.price === entry.price ? fallback : target.price;
      return [
        entry,
        { time: target.time, price: tgt },
        { time: target.time, price: entry.price - (tgt - entry.price) / 2 },
      ];
    },
    constrain(points, anchor) {
      const [entry, target, stop] = points;
      if (!entry || !target || !stop) return points;
      // Target and stop share the right edge.
      const time = anchor === 2 ? stop.time : target.time;
      return [entry, { ...target, time }, { ...stop, time }];
    },
    draw(c) {
      const [e, t, s] = c.pts;
      const [de, dt, ds] = c.data;
      if (!e || !t || !de || !dt) return;
      const stopPx = s ?? { x: t.x, y: e.y - (t.y - e.y) / 2 };
      const stopPrice = ds?.price ?? de.price - (dt.price - de.price) / 2;
      const left = Math.min(e.x, t.x);
      const width = Math.abs(t.x - e.x);
      c.ctx.fillStyle = withAlpha(c.colors.up, 0.18);
      c.ctx.fillRect(left, Math.min(e.y, t.y), width, Math.abs(t.y - e.y));
      c.ctx.fillStyle = withAlpha(c.colors.down, 0.18);
      c.ctx.fillRect(left, Math.min(e.y, stopPx.y), width, Math.abs(stopPx.y - e.y));
      stroke(c.ctx, { ...c.style, width: 1, dash: 'solid' });
      line(c.ctx, { x: left, y: e.y }, { x: left + width, y: e.y });
      const reward = Math.abs(dt.price - de.price);
      const risk = Math.abs(stopPrice - de.price);
      const mid = left + width / 2;
      label(
        c,
        `Target ${c.formatPrice(dt.price)} (${signed(pct(de.price, dt.price))}%)`,
        mid,
        t.y + (t.y < e.y ? -11 : 11),
        'center',
      );
      label(
        c,
        `Stop ${c.formatPrice(stopPrice)} (${signed(pct(de.price, stopPrice))}%)`,
        mid,
        stopPx.y + (stopPx.y < e.y ? -11 : 11),
        'center',
      );
      label(
        c,
        `${long ? 'Long' : 'Short'} · R:R ${risk === 0 ? '∞' : (reward / risk).toFixed(2)}`,
        mid,
        e.y,
        'center',
      );
    },
    hit({ pts: [e, t, s], p, tol }) {
      if (!e || !t) return false;
      const stopY = s?.y ?? e.y - (t.y - e.y) / 2;
      const r = {
        left: Math.min(e.x, t.x),
        right: Math.max(e.x, t.x),
        top: Math.min(t.y, stopY, e.y),
        bottom: Math.max(t.y, stopY, e.y),
      };
      return inRect(p, r, tol);
    },
  };
}

// ---------------------------------------------------------------- registry

export const TOOLS: ToolDef[] = [
  lineTool('trend-line', 'Trend line', false, false),
  lineTool('ray', 'Ray', false, true),
  lineTool('extended-line', 'Extended line', true, true),
  lineTool('arrow', 'Arrow', false, false, true),
  {
    id: 'horizontal-line',
    label: 'Horizontal line',
    group: 'lines',
    clicks: 1,
    draw(c) {
      const [a] = c.pts;
      const [d] = c.data;
      if (!a || !d) return;
      stroke(c.ctx, c.style);
      line(c.ctx, { x: c.rect.left, y: a.y }, { x: c.rect.right, y: a.y });
      label(c, c.formatPrice(d.price), c.rect.right - 4, a.y - 10, 'right', false);
    },
    hit: ({ pts: [a], p, tol }) => !!a && Math.abs(p.y - a.y) <= tol,
  },
  {
    id: 'horizontal-ray',
    label: 'Horizontal ray',
    group: 'lines',
    clicks: 1,
    draw(c) {
      const [a] = c.pts;
      const [d] = c.data;
      if (!a || !d) return;
      stroke(c.ctx, c.style);
      line(c.ctx, a, { x: c.rect.right, y: a.y });
      label(c, c.formatPrice(d.price), a.x + 4, a.y - 10, 'left', false);
    },
    hit: ({ pts: [a], p, tol }) => !!a && p.x >= a.x - tol && Math.abs(p.y - a.y) <= tol,
  },
  {
    id: 'vertical-line',
    label: 'Vertical line',
    group: 'lines',
    clicks: 1,
    draw(c) {
      const [a] = c.pts;
      if (!a) return;
      stroke(c.ctx, c.style);
      line(c.ctx, { x: a.x, y: c.rect.top }, { x: a.x, y: c.rect.bottom });
    },
    hit: ({ pts: [a], p, tol }) => !!a && Math.abs(p.x - a.x) <= tol,
  },
  {
    id: 'cross-line',
    label: 'Cross line',
    group: 'lines',
    clicks: 1,
    draw(c) {
      const [a] = c.pts;
      if (!a) return;
      stroke(c.ctx, c.style);
      line(c.ctx, { x: a.x, y: c.rect.top }, { x: a.x, y: c.rect.bottom });
      line(c.ctx, { x: c.rect.left, y: a.y }, { x: c.rect.right, y: a.y });
    },
    hit: ({ pts: [a], p, tol }) =>
      !!a && (Math.abs(p.x - a.x) <= tol || Math.abs(p.y - a.y) <= tol),
  },
  {
    id: 'rectangle',
    label: 'Rectangle',
    group: 'shapes',
    clicks: 2,
    draw(c) {
      const [a, b] = c.pts;
      if (!a || !b) return;
      const r = rectFrom(a, b);
      c.ctx.fillStyle = withAlpha(c.style.color, 0.12);
      c.ctx.fillRect(r.left, r.top, r.right - r.left, r.bottom - r.top);
      stroke(c.ctx, c.style);
      c.ctx.strokeRect(r.left, r.top, r.right - r.left, r.bottom - r.top);
    },
    hit: ({ pts: [a, b], p, tol }) =>
      !!a && !!b && (inRect(p, rectFrom(a, b)) || distToRectBorder(p, rectFrom(a, b)) <= tol),
  },
  {
    id: 'parallel-channel',
    label: 'Parallel channel',
    group: 'shapes',
    clicks: 3,
    draw(c) {
      const [a, b, third] = c.pts;
      if (!a || !b) return;
      stroke(c.ctx, c.style);
      line(c.ctx, a, b);
      if (!third) return;
      const off = channelOffset(a, b, third);
      const a2 = { x: a.x, y: a.y + off };
      const b2 = { x: b.x, y: b.y + off };
      c.ctx.fillStyle = withAlpha(c.style.color, 0.1);
      c.ctx.beginPath();
      c.ctx.moveTo(a.x, a.y);
      c.ctx.lineTo(b.x, b.y);
      c.ctx.lineTo(b2.x, b2.y);
      c.ctx.lineTo(a2.x, a2.y);
      c.ctx.closePath();
      c.ctx.fill();
      line(c.ctx, a2, b2);
      c.ctx.setLineDash([3, 3]);
      line(c.ctx, { x: a.x, y: a.y + off / 2 }, { x: b.x, y: b.y + off / 2 });
    },
    hit({ pts: [a, b, third], p, tol }) {
      if (!a || !b) return false;
      if (distToSegment(p, a, b) <= tol) return true;
      if (!third) return false;
      const off = channelOffset(a, b, third);
      if (distToSegment(p, { x: a.x, y: a.y + off }, { x: b.x, y: b.y + off }) <= tol) return true;
      // Inside the band.
      const inX = p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x);
      const base = channelOffset(a, b, p);
      return inX && (off >= 0 ? base >= 0 && base <= off : base <= 0 && base >= off);
    },
  },
  {
    id: 'fib-retracement',
    label: 'Fib retracement',
    group: 'fibonacci',
    clicks: 2,
    draw(c) {
      const [a, b] = c.pts;
      const [da, db] = c.data;
      if (!a || !b || !da || !db) return;
      const left = Math.min(a.x, b.x);
      const right = Math.max(a.x, b.x);
      const yOf = (price: number) =>
        b.y + ((a.y - b.y) * (price - db.price)) / (da.price - db.price || 1);
      stroke(c.ctx, { ...c.style, dash: 'dotted', width: 1 });
      line(c.ctx, a, b);
      for (const { level, price } of fibPrices(da.price, db.price)) {
        const y = yOf(price);
        stroke(c.ctx, { ...c.style, dash: 'solid', width: 1 });
        line(c.ctx, { x: left, y }, { x: right, y });
        label(c, `${level} (${c.formatPrice(price)})`, left - 4, y, 'right', false);
      }
    },
    hit({ pts: [a, b], p, tol }) {
      if (!a || !b) return false;
      const left = Math.min(a.x, b.x) - tol;
      const right = Math.max(a.x, b.x) + tol;
      if (p.x < left || p.x > right) return false;
      return [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1].some(
        (l) => Math.abs(p.y - (b.y + (a.y - b.y) * l)) <= tol,
      );
    },
  },
  rangeTool('price-range', 'Price range', true, false),
  rangeTool('date-range', 'Date range', false, true),
  rangeTool('date-price-range', 'Date & price range', true, true),
  positionTool('long-position', 'Long position'),
  positionTool('short-position', 'Short position'),
  {
    id: 'text',
    label: 'Text',
    group: 'annotation',
    clicks: 1,
    draw(c) {
      const [a] = c.pts;
      if (!a) return;
      c.ctx.save();
      c.ctx.font = '13px ui-sans-serif, system-ui, sans-serif';
      c.ctx.textBaseline = 'middle';
      c.ctx.fillStyle = c.style.color;
      c.ctx.fillText(c.drawing.text || 'Text', a.x, a.y);
      c.ctx.restore();
    },
    hit({ pts: [a], p, tol, drawing }) {
      if (!a) return false;
      const width = Math.max(4, (drawing.text || 'Text').length) * 7.2;
      return inRect(p, { left: a.x, right: a.x + width, top: a.y - 9, bottom: a.y + 9 }, tol);
    },
  },
];

export const TOOL_BY_ID = new Map(TOOLS.map((t) => [t.id, t]));

export const TOOL_GROUPS: { group: ToolGroup; label: string }[] = [
  { group: 'lines', label: 'Lines' },
  { group: 'shapes', label: 'Shapes' },
  { group: 'fibonacci', label: 'Fibonacci' },
  { group: 'measure', label: 'Measure' },
  { group: 'positions', label: 'Positions' },
  { group: 'annotation', label: 'Annotation' },
];
