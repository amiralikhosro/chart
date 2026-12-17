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
  extendSides,
  extensionOf,
  fillLevelBands,
  fillOf,
  formatAmount,
  label,
  labelsOn,
  levelText,
  levelsOf,
  positionSizing,
  trendLineOn,
  line,
  pct,
  pricesOn,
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
import type { Drawing, ToolId } from './model';
import {
  FIB_CHANNEL_LEVELS,
  FIB_CIRCLE_LEVELS,
  FIB_EXTENSION_LEVELS,
  FIB_FAN_LEVELS,
  GANN_LEVELS,
  GANN_FAN_RATIOS,
  FIB_TIME_ZONES,
  MORE_TOOLS,
} from './tools-more';

export type { DrawContext, HitContext, ToolDef, ToolGroup } from './draw-utils';

// ---------------------------------------------------------------- tool factories

/** Default extension of a line tool: [past its first point, past its second point]. */
const EXTEND_DEFAULT: Partial<Record<ToolId, readonly [boolean, boolean]>> = {
  ray: [false, true],
  'extended-line': [true, true],
  // The channel's levels run past the second point.
  'fib-channel': [false, true],
};

/**
 * Extension a line drawing actually has, as screen sides (left/right in time order): the
 * drawing's own setting, else the tool's default mapped by which point is earlier.
 */
export function effectiveExtension(d: Pick<Drawing, 'tool' | 'points' | 'options'>): {
  left: boolean;
  right: boolean;
} {
  const [start, end] = EXTEND_DEFAULT[d.tool] ?? [false, false];
  const [a, b] = d.points;
  const aIsLeft = !a || !b || a.time <= b.time;
  return {
    left: d.options?.extendLeft ?? (aIsLeft ? start : end),
    right: d.options?.extendRight ?? (aIsLeft ? end : start),
  };
}

/**
 * The base line of a parallel channel from its left to its right end, continued to the pane
 * edges on the sides that are extended (the offset line is the same span, shifted).
 */
function channelSpan(
  a: Px,
  b: Px,
  rect: { left: number; right: number },
  ext: { left: boolean; right: boolean },
): [Px, Px] {
  const [l, r] = a.x <= b.x ? [a, b] : [b, a];
  if (l.x === r.x) return [l, r];
  const slope = (r.y - l.y) / (r.x - l.x);
  const at = (x: number): Px => ({ x, y: l.y + slope * (x - l.x) });
  return [
    ext.left ? at(Math.min(l.x, rect.left)) : l,
    ext.right ? at(Math.max(r.x, rect.right)) : r,
  ];
}

function lineTool(id: ToolId, title: string, arrow = false): ToolDef {
  const [extendStart, extendEnd] = EXTEND_DEFAULT[id] ?? [false, false];
  return {
    id,
    label: title,
    group: 'lines',
    clicks: 2,
    shiftLock: true,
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
      if (showPrice && pricesOn(c)) {
        const diff = db.price - da.price;
        parts.push(
          `${diff < 0 ? '−' : '+'}${c.formatPrice(Math.abs(diff))} (${signed(pct(da.price, db.price))}%)`,
        );
      }
      if (showTime) parts.push(`${c.barsBetween(da, db)} bars`);
      if (labelsOn(c) && parts.length)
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
      const zoneAlpha = c.drawing.options?.fillOpacity ?? 0.18;
      c.ctx.fillStyle = withAlpha(c.drawing.options?.targetColor ?? c.colors.up, zoneAlpha);
      c.ctx.fillRect(left, Math.min(e.y, t.y), width, Math.abs(t.y - e.y));
      c.ctx.fillStyle = withAlpha(c.drawing.options?.stopColor ?? c.colors.down, zoneAlpha);
      c.ctx.fillRect(left, Math.min(e.y, stopPx.y), width, Math.abs(stopPx.y - e.y));
      stroke(c.ctx, { ...c.style, width: 1, dash: 'solid' });
      line(c.ctx, { x: left, y: e.y }, { x: left + width, y: e.y });
      const reward = Math.abs(dt.price - de.price);
      const risk = Math.abs(stopPrice - de.price);
      const mid = left + width / 2;
      const shown = pricesOn(c);
      // Compact Target/Stop always (when labels on). R:R, amounts and Qty only while focused.
      const detail = !!c.focused;
      const size = detail ? positionSizing(de.price, dt.price, stopPrice, c.drawing.options) : null;
      const amount = (v: number | undefined, sign: '+' | '−') =>
        v === undefined ? '' : ` · ${sign}${formatAmount(v)}`;
      if (labelsOn(c)) {
        label(
          c,
          (shown
            ? `Target ${c.formatPrice(dt.price)} (${signed(pct(de.price, dt.price))}%)`
            : `Target ${signed(pct(de.price, dt.price))}%`) + amount(size?.rewardAmount, '+'),
          mid,
          t.y + (t.y < e.y ? -11 : 11),
          'center',
        );
        label(
          c,
          (shown
            ? `Stop ${c.formatPrice(stopPrice)} (${signed(pct(de.price, stopPrice))}%)`
            : `Stop ${signed(pct(de.price, stopPrice))}%`) + amount(size?.riskAmount, '−'),
          mid,
          stopPx.y + (stopPx.y < e.y ? -11 : 11),
          'center',
        );
      }
      if (detail) {
        label(
          c,
          `${long ? 'Long' : 'Short'} · R:R ${risk === 0 ? '∞' : (reward / risk).toFixed(2)}`,
          mid,
          e.y,
          'center',
        );
        if (size) {
          label(
            c,
            `Qty ${formatAmount(size.quantity, 4)} · Risk ${formatAmount(size.riskAmount)}` +
              (size.riskOfAccount === null ? '' : ` (${+size.riskOfAccount.toFixed(2)}%)`),
            mid,
            e.y + 20,
            'center',
          );
        }
      }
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
  lineTool('trend-line', 'Trend line'),
  lineTool('ray', 'Ray'),
  lineTool('extended-line', 'Extended line'),
  lineTool('arrow', 'Arrow', true),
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
      if (pricesOn(c)) label(c, c.formatPrice(d.price), c.rect.right - 4, a.y - 10, 'right', false);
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
      if (pricesOn(c)) label(c, c.formatPrice(d.price), a.x + 4, a.y - 10, 'left', false);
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
      if (!third) {
        line(c.ctx, a, b);
        return;
      }
      const off = channelOffset(a, b, third);
      const [p, q] = channelSpan(a, b, c.rect, extendSides(c));
      const p2 = { x: p.x, y: p.y + off };
      const q2 = { x: q.x, y: q.y + off };
      c.ctx.fillStyle = fillOf(c, 0.1);
      c.ctx.beginPath();
      c.ctx.moveTo(p.x, p.y);
      c.ctx.lineTo(q.x, q.y);
      c.ctx.lineTo(q2.x, q2.y);
      c.ctx.lineTo(p2.x, p2.y);
      c.ctx.closePath();
      c.ctx.fill();
      line(c.ctx, p, q);
      line(c.ctx, p2, q2);
      c.ctx.setLineDash([3, 3]);
      line(c.ctx, { x: p.x, y: p.y + off / 2 }, { x: q.x, y: q.y + off / 2 });
    },
    hit({ pts: [a, b, third], p, tol, rect, drawing }) {
      if (!a || !b) return false;
      const [s, e] = channelSpan(a, b, rect, extendSides({ drawing }));
      if (distToSegment(p, s, e) <= tol) return true;
      if (!third) return false;
      const off = channelOffset(a, b, third);
      if (distToSegment(p, { x: s.x, y: s.y + off }, { x: e.x, y: e.y + off }) <= tol) return true;
      // Inside the band.
      const inX = p.x >= Math.min(s.x, e.x) && p.x <= Math.max(s.x, e.x);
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
      const ext = extendSides(c);
      const left = ext.left ? c.rect.left : Math.min(a.x, b.x);
      const right = ext.right ? c.rect.right : Math.max(a.x, b.x);
      if (trendLineOn(c)) {
        stroke(c.ctx, { ...c.style, dash: 'dotted', width: 1 });
        line(c.ctx, a, b);
      }
      const levels = levelsOf(c, FIB_LEVELS);
      const rev = !!c.drawing.options?.fibReverse;
      const prices = fibPrices(
        rev ? db.price : da.price,
        rev ? da.price : db.price,
        levels.map((l) => l.value),
        !!c.drawing.options?.logLevels,
      );
      const rows = levels.flatMap(({ value, color, fill }, k) => {
        const price = prices[k]!.price;
        const y = c.priceToY(price);
        return y === null ? [] : [{ value, color, fill, price, y }];
      });
      fillLevelBands(c, rows, left, right);
      for (const { value, color, price, y } of rows) {
        stroke(c.ctx, { ...c.style, color: color ?? c.style.color, dash: 'solid', width: 1 });
        line(c.ctx, { x: left, y }, { x: right, y });
        if (labelsOn(c)) {
          const name = levelText(c, value);
          const text = pricesOn(c) ? `${name} (${c.formatPrice(price)})` : name;
          if (ext.left) label(c, text, c.rect.left + 4, y - 8, 'left', false);
          else label(c, text, left - 4, y, 'right', false);
        }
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
      const ext = extendSides(h);
      const left = (ext.left ? h.rect.left : Math.min(a.x, b.x)) - tol;
      const right = (ext.right ? h.rect.right : Math.max(a.x, b.x)) + tol;
      if (p.x < left || p.x > right) return false;
      const rev = !!h.drawing.options?.fibReverse;
      return fibPrices(
        rev ? db.price : da.price,
        rev ? da.price : db.price,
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
  /** One background color is editable (positions have a target and a stop color instead). */
  fillColor: boolean;
  /** Painted in one color (marks, highlighter): no separate border and background. */
  singleColor: boolean;
  /** The fill is optional (Fib background): an on/off switch, off by default. */
  fillToggle: boolean;
  /** Prices in labels can be turned off (level prices, price lines, ranges, positions). */
  prices: boolean;
  /** Price/level/measure labels that can be turned off. */
  labels: boolean;
  /** Its point prices appear on the price scale (and can be turned off there). */
  axisPrices: boolean;
  /** Editable text with size and color. */
  text: boolean;
  /** Default levels when the tool has editable levels. */
  levels: readonly number[] | null;
  /** Volume profile settings (rows, value area, width, side, POC/VA lines). */
  profile: boolean;
  /** Only the time of its points matters (their prices are ignored). */
  timeOnly: boolean;
  /** Fib: reverse the scale (level 0 at the other end). */
  fibReverse: boolean;
  /** Fib: the dotted trend line between the points can be hidden. */
  trendLine: boolean;
  /** Fib/Gann: level labels can show percentages instead of ratios. */
  percentLevels: boolean;
  /** Long/short position: account size, risk % and quantity. */
  position: boolean;
  /** Drawn by dragging: no point list worth editing. */
  freehand: boolean;
  /** Line width applies (marks, ranges, positions, Fib levels and plain text don't use it). */
  width: boolean;
  /** Line dash applies (the highlighter is solid ink). */
  dash: boolean;
}

const EXTEND = new Set<ToolId>([
  'trend-line',
  'ray',
  'extended-line',
  'arrow',
  'info-line',
  'trend-angle',
  'fib-retracement',
  'fib-extension',
  'fib-channel',
  'parallel-channel',
]);
/** Two zones, each with its own color (`targetColor`, `stopColor`). */
const POSITIONS = new Set<ToolId>(['long-position', 'short-position']);
const MARKS = new Set<ToolId>(['arrow-up', 'arrow-down', 'flag']);
const FIXED_LINES = new Set<ToolId>([
  ...MARKS,
  ...POSITIONS,
  'price-range',
  'date-range',
  'date-price-range',
  'fib-retracement',
  'fib-extension',
  'text',
]);
/** Text boxes: their border is solid. */
const BOXED_TEXT = new Set<ToolId>(['callout', 'price-label']);
const FILL_TOGGLE = new Set<ToolId>(['fib-retracement', 'fib-extension', 'fib-channel']);
const PRICES = new Set<ToolId>([
  'fixed-range-volume-profile',
  'horizontal-line',
  'horizontal-ray',
  'fib-retracement',
  'fib-extension',
  'price-range',
  'date-price-range',
  'long-position',
  'short-position',
  'info-line',
]);
const FILL = new Set<ToolId>([
  'fixed-range-volume-profile',
  'long-position',
  'short-position',
  'arrow-up',
  'arrow-down',
  'flag',
  'rectangle',
  'ellipse',
  'circle',
  'triangle',
  'parallel-channel',
  'pitchfork',
  'schiff-pitchfork',
  'modified-schiff-pitchfork',
  'gann-box',
  'highlighter',
  'xabcd',
  'head-shoulders',
  'price-range',
  'date-range',
  'date-price-range',
  'callout',
  'price-label',
  'fib-retracement',
  'fib-extension',
  'fib-channel',
]);
const LABELS = new Set<ToolId>([
  'head-shoulders',
  'triangle-pattern',
  'three-drives',
  'elliott-impulse',
  'elliott-correction',
  'elliott-triangle',
  'elliott-combo',
  'fixed-range-volume-profile',
  'fib-retracement',
  'fib-extension',
  'fib-channel',
  'fib-fan',
  'fib-time-zone',
  'fib-circles',
  'gann-box',
  'gann-fan',
  'info-line',
  'trend-angle',
  'xabcd',
  'abcd',
  'price-range',
  'date-range',
  'date-price-range',
]);
const FIB_REVERSE = new Set<ToolId>(['fib-retracement', 'fib-extension', 'fib-channel']);
const TREND_LINE = new Set<ToolId>(['fib-retracement', 'fib-extension']);
const LEVELS: Partial<Record<ToolId, readonly number[]>> = {
  'fib-retracement': FIB_LEVELS,
  'fib-extension': FIB_EXTENSION_LEVELS,
  'fib-channel': FIB_CHANNEL_LEVELS,
  'fib-fan': FIB_FAN_LEVELS,
  'fib-circles': FIB_CIRCLE_LEVELS,
  'gann-box': GANN_LEVELS,
  'gann-fan': GANN_FAN_RATIOS,
  'fib-time-zone': FIB_TIME_ZONES,
};
/** Levels labelled by name (zone number, 1×2), not as ratio/percent. */
const NAMED_LEVELS = new Set<ToolId>(['gann-fan', 'fib-time-zone']);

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
    fillColor: FILL.has(id) && !FILL_TOGGLE.has(id) && !POSITIONS.has(id),
    singleColor: MARKS.has(id) || id === 'highlighter',
    fillToggle: FILL_TOGGLE.has(id),
    prices: PRICES.has(id),
    labels: LABELS.has(id),
    axisPrices:
      id !== 'fixed-range-volume-profile' &&
      id !== 'vertical-line' &&
      !TOOL_BY_ID.get(id)?.freehand,
    text: TOOL_BY_ID.get(id)?.defaultText !== undefined,
    levels: LEVELS[id] ?? null,
    profile: id === 'fixed-range-volume-profile',
    timeOnly: id === 'fixed-range-volume-profile' || id === 'vertical-line',
    fibReverse: FIB_REVERSE.has(id),
    trendLine: TREND_LINE.has(id),
    percentLevels: id in LEVELS && !NAMED_LEVELS.has(id),
    position: id === 'long-position' || id === 'short-position',
    freehand: !!TOOL_BY_ID.get(id)?.freehand,
    width: !FIXED_LINES.has(id),
    dash: !FIXED_LINES.has(id) && id !== 'highlighter' && !BOXED_TEXT.has(id),
  };
}
