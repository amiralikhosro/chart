import {
  FIB_LEVELS,
  channelOffset,
  clipLine,
  distToRectBorder,
  distToSegment,
  fibPrices,
  inRect,
  rectFrom,
} from './geometry';
import {
  extensionOf,
  fillOf,
  label,
  labelsOn,
  levelsOf,
  line,
  pct,
  segmentTo,
  signed,
  stroke,
  placeText,
  textStyle,
  withAlpha,
  type HAlign,
  type ToolDef,
  type ToolGroup,
  type VAlign,
} from './draw-utils';
import type { Px } from './geometry';
import type { ToolId } from './model';
import {
  FIB_CHANNEL_LEVELS,
  FIB_CIRCLE_LEVELS,
  FIB_EXTENSION_LEVELS,
  FIB_FAN_LEVELS,
  GANN_LEVELS,
  MORE_TOOLS,
} from './tools-more';

export type { DrawContext, HitContext, ToolDef, ToolGroup } from './draw-utils';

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
      const [start, end] = extensionOf(c, extendStart, extendEnd);
      segmentTo(c, a, b, start, end);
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
    hit(h) {
      const [a, b] = h.pts;
      if (!a || !b) return false;
      const [start, end] = extensionOf(h, extendStart, extendEnd);
      const seg = clipLine(a, b, h.rect, start, end);
      return !!seg && distToSegment(h.p, seg[0], seg[1]) <= h.tol;
    },
  };
}

function rangeTool(id: ToolId, title: string, showPrice: boolean, showTime: boolean): ToolDef {
  return {
    id,
    label: title,
    group: 'measure',
    clicks: 2,
    box: 'xy',
    draw(c) {
      const [a, b] = c.pts;
      const [da, db] = c.data;
      if (!a || !b || !da || !db) return;
      const r = rectFrom(a, b);
      const up = db.price >= da.price;
      c.ctx.fillStyle = c.drawing.options?.fillColor
        ? fillOf(c, 0.15)
        : withAlpha(up ? c.colors.up : c.colors.down, c.drawing.options?.fillOpacity ?? 0.15);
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
      if (labelsOn(c)) label(c, parts.join(' · '), midX, up ? r.top - 12 : r.bottom + 12, 'center');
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
      // The second click sets the distance; the side is the tool's (a long's target is
      // above entry whichever way the user dragged).
      const dist = Math.abs(target.price - entry.price) || entry.price * 0.02;
      const tgt = entry.price + (long ? dist : -dist);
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
      if (labelsOn(c)) label(c, c.formatPrice(d.price), c.rect.right - 4, a.y - 10, 'right', false);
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
      if (labelsOn(c)) label(c, c.formatPrice(d.price), a.x + 4, a.y - 10, 'left', false);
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
    box: 'xy',
    draw(c) {
      const [a, b] = c.pts;
      if (!a || !b) return;
      const r = rectFrom(a, b);
      c.ctx.fillStyle = fillOf(c, 0.12);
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
      c.ctx.fillStyle = fillOf(c, 0.1);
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
      stroke(c.ctx, { ...c.style, dash: 'dotted', width: 1 });
      line(c.ctx, a, b);
      const levels = levelsOf(c, FIB_LEVELS);
      const prices = fibPrices(
        da.price,
        db.price,
        levels.map((l) => l.value),
        !!c.drawing.options?.logLevels,
      );
      for (const [k, { value, color }] of levels.entries()) {
        const price = prices[k]!.price;
        const y = c.priceToY(price);
        if (y === null) continue;
        stroke(c.ctx, { ...c.style, color: color ?? c.style.color, dash: 'solid', width: 1 });
        line(c.ctx, { x: left, y }, { x: right, y });
        if (labelsOn(c))
          label(c, `${value} (${c.formatPrice(price)})`, left - 4, y, 'right', false);
      }
    },
    hit(h) {
      const {
        pts: [a, b],
        data: [da, db],
        p,
        tol,
        priceToY,
      } = h;
      if (!a || !b || !da || !db) return false;
      const left = Math.min(a.x, b.x) - tol;
      const right = Math.max(a.x, b.x) + tol;
      if (p.x < left || p.x > right) return false;
      return fibPrices(
        da.price,
        db.price,
        levelsOf(h, FIB_LEVELS).map((l) => l.value),
        !!h.drawing.options?.logLevels,
      ).some(({ price }) => {
        const y = priceToY(price);
        return y !== null && Math.abs(p.y - y) <= tol;
      });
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
    defaultText: 'Text',
    draw(c) {
      const [a] = c.pts;
      if (!a) return;
      const t = textStyle(c, 13);
      const at = textToolPlacement(a, c.drawing.options, t.size);
      c.ctx.save();
      c.ctx.font = t.font;
      c.ctx.textBaseline = 'middle';
      c.ctx.textAlign = at.align;
      c.ctx.fillStyle = t.color;
      c.ctx.fillText(c.drawing.text || 'Text', at.x, at.y);
      c.ctx.restore();
    },
    hit({ pts: [a], p, tol, drawing }) {
      if (!a) return false;
      const size = drawing.options?.fontSize ?? 13;
      const width = Math.max(4, (drawing.text || 'Text').length) * size * 0.56;
      const at = textToolPlacement(a, drawing.options, size);
      const left =
        at.align === 'left' ? at.x : at.align === 'right' ? at.x - width : at.x - width / 2;
      return inRect(
        p,
        { left, right: left + width, top: at.y - size * 0.7, bottom: at.y + size * 0.7 },
        tol,
      );
    },
  },
];

TOOLS.push(...MORE_TOOLS);

export const TOOL_BY_ID = new Map(TOOLS.map((t) => [t.id, t]));

export const TOOL_GROUPS: { group: ToolGroup; label: string }[] = [
  { group: 'lines', label: 'Lines' },
  { group: 'pitchforks', label: 'Pitchforks' },
  { group: 'shapes', label: 'Shapes' },
  { group: 'fibonacci', label: 'Fibonacci' },
  { group: 'gann', label: 'Gann' },
  { group: 'patterns', label: 'Patterns' },
  { group: 'measure', label: 'Measure' },
  { group: 'positions', label: 'Positions' },
  { group: 'annotation', label: 'Annotation' },
];

/** Which settings a tool's drawings have (drives the drawing settings dialog). */
export interface ToolCapabilities {
  /** Extend left/right. */
  extend: boolean;
  /** Fill color and opacity. */
  fill: boolean;
  /** Price/level/measure labels that can be turned off. */
  labels: boolean;
  /** Editable text with size and color. */
  text: boolean;
  /** Default levels when the tool has editable levels. */
  levels: readonly number[] | null;
  /** Volume profile settings (rows, value area, width). */
  profile: boolean;
}

const EXTEND = new Set<ToolId>(['trend-line', 'ray', 'extended-line', 'arrow']);
const FILL = new Set<ToolId>([
  'rectangle',
  'ellipse',
  'circle',
  'triangle',
  'parallel-channel',
  'pitchfork',
  'schiff-pitchfork',
  'modified-schiff-pitchfork',
  'gann-box',
  'xabcd',
  'head-shoulders',
  'price-range',
  'date-range',
  'date-price-range',
  'callout',
  'price-label',
]);
const LABELS = new Set<ToolId>([
  'fixed-range-volume-profile',
  'horizontal-line',
  'horizontal-ray',
  'fib-retracement',
  'fib-extension',
  'fib-channel',
  'fib-fan',
  'fib-time-zone',
  'fib-circles',
  'gann-box',
  'gann-fan',
  'xabcd',
  'abcd',
  'price-range',
  'date-range',
  'date-price-range',
]);
const LEVELS: Partial<Record<ToolId, readonly number[]>> = {
  'fib-retracement': FIB_LEVELS,
  'fib-extension': FIB_EXTENSION_LEVELS,
  'fib-channel': FIB_CHANNEL_LEVELS,
  'fib-fan': FIB_FAN_LEVELS,
  'fib-circles': FIB_CIRCLE_LEVELS,
  'gann-box': GANN_LEVELS,
};

/** The text tool's text around its point: right of it and centred on it by default. */
function textToolPlacement(
  a: Px,
  options: { textAlign?: HAlign; textVAlign?: VAlign } | undefined,
  size: number,
) {
  return placeText(
    'point',
    [a],
    options?.textAlign ?? 'right',
    options?.textVAlign ?? 'middle',
    size,
    1,
    0,
  )!;
}

export function toolCapabilities(id: ToolId): ToolCapabilities {
  return {
    extend: EXTEND.has(id),
    fill: FILL.has(id),
    labels: LABELS.has(id),
    text: TOOL_BY_ID.get(id)?.defaultText !== undefined,
    levels: LEVELS[id] ?? null,
    profile: id === 'fixed-range-volume-profile',
  };
}
