import { clipLine, distToSegment, inRect, rectFrom, type Px } from './geometry';
import { fixedRangeVolumeProfile } from './frvp';
import {
  fillOf,
  fillPolygon,
  label,
  labelsOn,
  levelsOf,
  line,
  pct,
  polyline,
  rayFrom,
  signed,
  stroke,
  textStyle,
  type DrawContext,
  type HitContext,
  type ToolDef,
  type ToolGroup,
} from './draw-utils';
import type { ToolId } from './model';

// ---------------------------------------------------------------- shared geometry

const mid = (a: Px, b: Px): Px => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const sub = (a: Px, b: Px): Px => ({ x: a.x - b.x, y: a.y - b.y });

/** Distance from p to a ray from a towards dir, clipped to the pane. */
function distToRay(h: HitContext, a: Px, dir: Px): number {
  const seg = clipLine(a, { x: a.x + dir.x, y: a.y + dir.y }, h.rect, false, true);
  return seg ? distToSegment(h.p, seg[0], seg[1]) : Infinity;
}

const nearPolyline = (p: Px, pts: readonly Px[], tol: number) =>
  pts.some((q, i) => i > 0 && distToSegment(p, pts[i - 1]!, q) <= tol);

/** Is p within an axis-aligned ellipse band of half-width tol around the outline? */
function nearEllipse(p: Px, c: Px, rx: number, ry: number, tol: number): boolean {
  if (rx <= 0 || ry <= 0) return false;
  const k = Math.hypot((p.x - c.x) / rx, (p.y - c.y) / ry);
  return Math.abs(k - 1) * Math.min(rx, ry) <= tol;
}

function ellipse(ctx: CanvasRenderingContext2D, c: Px, rx: number, ry: number) {
  if (rx <= 0 || ry <= 0) return;
  ctx.beginPath();
  ctx.ellipse(c.x, c.y, rx, ry, 0, 0, Math.PI * 2);
}

const ratio = (num: number, den: number) => (den === 0 ? '—' : Math.abs(num / den).toFixed(3));

// ---------------------------------------------------------------- lines

const trendAngle: ToolDef = {
  id: 'trend-angle',
  label: 'Trend angle',
  group: 'lines',
  clicks: 2,
  draw(c) {
    const [a, b] = c.pts;
    if (!a || !b) return;
    stroke(c.ctx, c.style);
    line(c.ctx, a, b);
    // Screen angle (what the eye sees), measured counter-clockwise from horizontal.
    const angle = Math.atan2(a.y - b.y, b.x - a.x);
    const r = 28;
    c.ctx.setLineDash([2, 2]);
    c.ctx.lineWidth = 1;
    line(c.ctx, a, { x: a.x + r + 12, y: a.y });
    c.ctx.beginPath();
    c.ctx.arc(a.x, a.y, r, 0, -angle, angle > 0);
    c.ctx.stroke();
    label(c, `${((angle * 180) / Math.PI).toFixed(1)}°`, a.x + r + 16, a.y - 10, 'left');
  },
  hit: ({ pts: [a, b], p, tol }) => !!a && !!b && distToSegment(p, a, b) <= tol,
};

const infoLine: ToolDef = {
  id: 'info-line',
  label: 'Info line',
  group: 'lines',
  clicks: 2,
  draw(c) {
    const [a, b] = c.pts;
    const [da, db] = c.data;
    if (!a || !b || !da || !db) return;
    stroke(c.ctx, c.style);
    line(c.ctx, a, b);
    const diff = db.price - da.price;
    const angle = (Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI;
    label(
      c,
      `${diff < 0 ? '−' : '+'}${c.formatPrice(Math.abs(diff))} (${signed(pct(da.price, db.price))}%) · ${c.barsBetween(da, db)} bars · ${angle.toFixed(1)}°`,
      b.x,
      b.y + (b.y >= a.y ? 16 : -16),
      'center',
    );
  },
  hit: ({ pts: [a, b], p, tol }) => !!a && !!b && distToSegment(p, a, b) <= tol,
};

// ---------------------------------------------------------------- pitchforks

type ForkKind = 'andrews' | 'schiff' | 'modified-schiff';

/** Origin of the median line: the handle, or a Schiff-shifted point towards p1. */
function forkOrigin(kind: ForkKind, p0: Px, p1: Px): Px {
  if (kind === 'schiff') return { x: p0.x, y: (p0.y + p1.y) / 2 };
  if (kind === 'modified-schiff') return mid(p0, p1);
  return p0;
}

function forkLines(kind: ForkKind, [p0, p1, p2]: Px[]) {
  if (!p0 || !p1 || !p2) return null;
  const m = mid(p1, p2);
  const origin = forkOrigin(kind, p0, p1);
  const dir = sub(m, origin);
  if (dir.x === 0 && dir.y === 0) return null;
  return { origin, m, dir, p0, p1, p2 };
}

function pitchfork(id: ToolId, title: string, kind: ForkKind): ToolDef {
  return {
    id,
    label: title,
    group: 'pitchforks',
    clicks: 3,
    draw(c) {
      const [p0, p1, p2] = c.pts;
      if (!p0 || !p1) return;
      stroke(c.ctx, c.style);
      if (!p2) {
        line(c.ctx, p0, p1);
        return;
      }
      const f = forkLines(kind, c.pts)!;
      if (!f) return;
      // Band between the tines, extended far enough to leave the pane.
      const far = Math.max(c.rect.right, c.rect.bottom) * 4;
      const len = Math.hypot(f.dir.x, f.dir.y);
      const ext = { x: (f.dir.x / len) * far, y: (f.dir.y / len) * far };
      fillPolygon(
        c.ctx,
        [p1, { x: p1.x + ext.x, y: p1.y + ext.y }, { x: p2.x + ext.x, y: p2.y + ext.y }, p2],
        fillOf(c, 0.08),
      );
      rayFrom(c, f.origin, f.dir);
      rayFrom(c, p1, f.dir);
      rayFrom(c, p2, f.dir);
      c.ctx.setLineDash([3, 3]);
      c.ctx.lineWidth = 1;
      line(c.ctx, p1, p2);
      if (kind !== 'andrews') line(c.ctx, p0, f.origin);
    },
    hit(h) {
      const f = forkLines(kind, h.pts);
      if (!f) return !!h.pts[0] && !!h.pts[1] && distToSegment(h.p, h.pts[0], h.pts[1]) <= h.tol;
      return (
        distToRay(h, f.origin, f.dir) <= h.tol ||
        distToRay(h, f.p1, f.dir) <= h.tol ||
        distToRay(h, f.p2, f.dir) <= h.tol ||
        distToSegment(h.p, f.p1, f.p2) <= h.tol
      );
    },
  };
}

/**
 * Level labels that would sit on top of each other (a narrow box, tightly spaced levels)
 * are skipped: only labels at least `gap` px from every one already drawn are kept.
 */
function spacedLabels(gap: number) {
  const placed: number[] = [];
  return (pos: number) => {
    if (placed.some((q) => Math.abs(q - pos) < gap)) return false;
    placed.push(pos);
    return true;
  };
}

// ---------------------------------------------------------------- fibonacci

export const FIB_EXTENSION_LEVELS = [0, 0.382, 0.618, 1, 1.272, 1.618, 2, 2.618] as const;
export const FIB_TIME_ZONES = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89] as const;
export const FIB_CHANNEL_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618] as const;
export const FIB_FAN_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786] as const;
export const FIB_CIRCLE_LEVELS = [0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618] as const;

/** Trend-based extension: projects the A→B move from C. */
export function fibExtensionPrices(
  a: number,
  b: number,
  c: number,
  levels: readonly number[] = FIB_EXTENSION_LEVELS,
  log = false,
) {
  // Log levels: the A→B move as a ratio, projected from C (positive prices only).
  if (log && a > 0 && b > 0 && c > 0) {
    const step = Math.log(b) - Math.log(a);
    return levels.map((level) => ({ level, price: Math.exp(Math.log(c) + step * level) }));
  }
  return levels.map((level) => ({ level, price: c + (b - a) * level }));
}

function extensionSpan(c: { pts: Px[] }) {
  const [a, b, p] = c.pts;
  if (!a || !b || !p) return null;
  const width = Math.max(40, Math.abs(b.x - a.x));
  return { left: p.x, right: p.x + width };
}

const fibExtension: ToolDef = {
  id: 'fib-extension',
  label: 'Trend-based Fib extension',
  group: 'fibonacci',
  clicks: 3,
  draw(c) {
    const [a, b, p] = c.pts;
    const [da, db, dp] = c.data;
    if (!a || !b) return;
    stroke(c.ctx, { ...c.style, dash: 'dotted', width: 1 });
    polyline(c.ctx, [a, b, ...(p ? [p] : [])]);
    if (!p || !da || !db || !dp) return;
    const span = extensionSpan(c)!;
    const levels = levelsOf(c, FIB_EXTENSION_LEVELS);
    const roomFor = spacedLabels(12);
    const prices = fibExtensionPrices(
      da.price,
      db.price,
      dp.price,
      levels.map((l) => l.value),
      !!c.drawing.options?.logLevels,
    );
    for (const [k, { value: level, color }] of levels.entries()) {
      const price = prices[k]!.price;
      const y = c.priceToY(price);
      if (y === null) continue;
      stroke(c.ctx, { ...c.style, color: color ?? c.style.color, dash: 'solid', width: 1 });
      line(c.ctx, { x: span.left, y }, { x: span.right, y });
      if (labelsOn(c) && roomFor(y))
        label(c, `${level} (${c.formatPrice(price)})`, span.right + 4, y, 'left', false);
    }
  },
  hit(h) {
    const [a, b, p] = h.pts;
    const [da, db, dp] = h.data;
    if (!a || !b) return false;
    if (nearPolyline(h.p, [a, b, ...(p ? [p] : [])], h.tol)) return true;
    const span = extensionSpan(h);
    if (!span || !da || !db || !dp || h.p.x < span.left - h.tol || h.p.x > span.right + h.tol)
      return false;
    const levels = levelsOf(h, FIB_EXTENSION_LEVELS).map((l) => l.value);
    return fibExtensionPrices(
      da.price,
      db.price,
      dp.price,
      levels,
      !!h.drawing.options?.logLevels,
    ).some(({ price }) => {
      const y = h.priceToY(price);
      return y !== null && Math.abs(h.p.y - y) <= h.tol;
    });
  },
};

/** Channel offset in px: vertical distance from the A→B line to C at C's x. */
function verticalOffset(a: Px, b: Px, c: Px): number {
  if (b.x === a.x) return c.y - a.y;
  return c.y - (a.y + ((c.x - a.x) * (b.y - a.y)) / (b.x - a.x));
}

const fibChannel: ToolDef = {
  id: 'fib-channel',
  label: 'Fib channel',
  group: 'fibonacci',
  clicks: 3,
  draw(c) {
    const [a, b, p] = c.pts;
    if (!a || !b) return;
    stroke(c.ctx, c.style);
    if (!p) {
      line(c.ctx, a, b);
      return;
    }
    const off = verticalOffset(a, b, p);
    const roomFor = spacedLabels(12);
    for (const { value: level, color } of levelsOf(c, FIB_CHANNEL_LEVELS)) {
      const a2 = { x: a.x, y: a.y + off * level };
      const b2 = { x: b.x, y: b.y + off * level };
      stroke(c.ctx, {
        ...c.style,
        color: color ?? c.style.color,
        width: level === 0 || level === 1 ? c.style.width : 1,
      });
      const seg = clipLine(a2, b2, c.rect, false, true);
      if (seg) line(c.ctx, seg[0], seg[1]);
      if (labelsOn(c) && roomFor(a2.y)) label(c, String(level), a2.x - 4, a2.y, 'right', false);
    }
  },
  hit(h) {
    const [a, b, p] = h.pts;
    if (!a || !b) return false;
    if (!p) return distToSegment(h.p, a, b) <= h.tol;
    const off = verticalOffset(a, b, p);
    return levelsOf(h, FIB_CHANNEL_LEVELS)
      .map((l) => l.value)
      .some((l) => distToRay(h, { x: a.x, y: a.y + off * l }, sub(b, a)) <= h.tol);
  },
};

const fibFan: ToolDef = {
  id: 'fib-fan',
  label: 'Fib speed resistance fan',
  group: 'fibonacci',
  clicks: 2,
  draw(c) {
    const [a, b] = c.pts;
    if (!a || !b) return;
    const roomFor = spacedLabels(12);
    for (const { value: level, color } of levelsOf(c, FIB_FAN_LEVELS)) {
      const target = { x: b.x, y: b.y + (a.y - b.y) * level };
      stroke(c.ctx, {
        ...c.style,
        color: color ?? c.style.color,
        width: level === 0 ? c.style.width : 1,
      });
      rayFrom(c, a, sub(target, a));
      if (labelsOn(c) && roomFor(target.y))
        label(c, String(level), b.x + 4, target.y, 'left', false);
    }
    c.ctx.setLineDash([2, 3]);
    c.ctx.lineWidth = 1;
    line(c.ctx, { x: b.x, y: a.y }, b);
  },
  hit(h) {
    const [a, b] = h.pts;
    if (!a || !b) return false;
    return levelsOf(h, FIB_FAN_LEVELS)
      .map((l) => l.value)
      .some((l) => distToRay(h, a, { x: b.x - a.x, y: (a.y - b.y) * l + b.y - a.y }) <= h.tol);
  },
};

/** x of every Fibonacci time zone: the A→B span (in bars, so in px) times 0, 1, 2, 3, 5… */
function timeZoneXs(a: Px, b: Px) {
  const unit = b.x - a.x;
  return FIB_TIME_ZONES.map((n) => ({ n, x: a.x + unit * n }));
}

const fibTimeZone: ToolDef = {
  id: 'fib-time-zone',
  label: 'Fib time zone',
  group: 'fibonacci',
  clicks: 2,
  draw(c) {
    const [a, b] = c.pts;
    if (!a || !b) return;
    if (a.x === b.x) {
      stroke(c.ctx, c.style);
      line(c.ctx, { x: a.x, y: c.rect.top }, { x: a.x, y: c.rect.bottom });
      return;
    }
    for (const { n, x } of timeZoneXs(a, b)) {
      if (x < c.rect.left - 1 || x > c.rect.right + 1) continue;
      stroke(c.ctx, { ...c.style, width: n === 0 ? c.style.width : 1 });
      line(c.ctx, { x, y: c.rect.top }, { x, y: c.rect.bottom });
      if (labelsOn(c)) label(c, String(n), x + 3, c.rect.top + 10, 'left', false);
    }
  },
  hit(h) {
    const [a, b] = h.pts;
    if (!a || !b) return false;
    return timeZoneXs(a, b).some(({ x }) => Math.abs(h.p.x - x) <= h.tol);
  },
};

/** Fib circles: ellipses centred on A whose level-1 outline passes through B. */
function circleRadii(a: Px, b: Px) {
  return { rx: Math.abs(b.x - a.x) * Math.SQRT2, ry: Math.abs(b.y - a.y) * Math.SQRT2 };
}

const fibCircles: ToolDef = {
  id: 'fib-circles',
  label: 'Fib circles',
  group: 'fibonacci',
  clicks: 2,
  draw(c) {
    const [a, b] = c.pts;
    if (!a || !b) return;
    const { rx, ry } = circleRadii(a, b);
    const roomFor = spacedLabels(20);
    for (const { value: level, color } of levelsOf(c, FIB_CIRCLE_LEVELS)) {
      stroke(c.ctx, {
        ...c.style,
        color: color ?? c.style.color,
        width: level === 1 ? c.style.width : 1,
      });
      ellipse(c.ctx, a, rx * level, ry * level);
      c.ctx.stroke();
      if (labelsOn(c) && roomFor(a.x + rx * level))
        label(c, String(level), a.x + rx * level + 3, a.y, 'left', false);
    }
    c.ctx.setLineDash([2, 3]);
    c.ctx.lineWidth = 1;
    line(c.ctx, a, b);
  },
  hit(h) {
    const [a, b] = h.pts;
    if (!a || !b) return false;
    const { rx, ry } = circleRadii(a, b);
    return levelsOf(h, FIB_CIRCLE_LEVELS).some(({ value: l }) =>
      nearEllipse(h.p, a, rx * l, ry * l, h.tol),
    );
  },
};

// ---------------------------------------------------------------- gann

export const GANN_LEVELS = [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1] as const;
/** Price units per time unit, relative to the 1×1 line through B. */
export const GANN_FAN_RATIOS = [1 / 8, 1 / 4, 1 / 3, 1 / 2, 1, 2, 3, 4, 8] as const;
const gannName = (r: number) => (r < 1 ? `1×${Math.round(1 / r)}` : `${r}×1`);

const gannBox: ToolDef = {
  id: 'gann-box',
  label: 'Gann box',
  group: 'gann',
  clicks: 2,
  draw(c) {
    const [a, b] = c.pts;
    if (!a || !b) return;
    const r = rectFrom(a, b);
    c.ctx.fillStyle = fillOf(c, 0.06);
    c.ctx.fillRect(r.left, r.top, r.right - r.left, r.bottom - r.top);
    const roomX = spacedLabels(22);
    const roomY = spacedLabels(12);
    for (const { value: level, color } of levelsOf(c, GANN_LEVELS)) {
      const x = a.x + (b.x - a.x) * level;
      const y = a.y + (b.y - a.y) * level;
      stroke(c.ctx, {
        ...c.style,
        color: color ?? c.style.color,
        width: level === 0 || level === 1 ? c.style.width : 1,
      });
      line(c.ctx, { x, y: r.top }, { x, y: r.bottom });
      line(c.ctx, { x: r.left, y }, { x: r.right, y });
      if (labelsOn(c) && roomX(x)) label(c, String(level), x, r.top - 8, 'center', false);
      if (labelsOn(c) && roomY(y)) label(c, String(level), r.left - 4, y, 'right', false);
    }
    c.ctx.setLineDash([2, 3]);
    c.ctx.lineWidth = 1;
    line(c.ctx, a, b);
    line(c.ctx, { x: a.x, y: b.y }, { x: b.x, y: a.y });
  },
  hit: ({ pts: [a, b], p, tol }) => !!a && !!b && inRect(p, rectFrom(a, b), tol),
};

const gannFan: ToolDef = {
  id: 'gann-fan',
  label: 'Gann fan',
  group: 'gann',
  clicks: 2,
  draw(c) {
    const [a, b] = c.pts;
    if (!a || !b) return;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    for (const r of GANN_FAN_RATIOS) {
      stroke(c.ctx, { ...c.style, width: r === 1 ? c.style.width : 1 });
      // r > 1: steeper (more price per bar) — reach B's price sooner.
      const dir = r >= 1 ? { x: dx / r, y: dy } : { x: dx, y: dy * r };
      rayFrom(c, a, dir);
      if (labelsOn(c)) label(c, gannName(r), a.x + dir.x + 3, a.y + dir.y, 'left', false);
    }
  },
  hit(h) {
    const [a, b] = h.pts;
    if (!a || !b) return false;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    return GANN_FAN_RATIOS.some(
      (r) => distToRay(h, a, r >= 1 ? { x: dx / r, y: dy } : { x: dx, y: dy * r }) <= h.tol,
    );
  },
};

// ---------------------------------------------------------------- patterns & waves

/** Each point's label sits above a local high and below a local low. */
function pointLabels(c: DrawContext, names: readonly string[]) {
  c.pts.forEach((p, i) => {
    const name = names[i];
    if (!name) return;
    const prev = c.pts[i - 1] ?? c.pts[i + 1];
    const next = c.pts[i + 1] ?? c.pts[i - 1];
    // Smaller y = higher price on screen.
    const isHigh = !prev || !next ? true : p.y <= Math.min(prev.y, next.y) || p.y < prev.y;
    label(c, name, p.x, p.y + (isHigh ? -14 : 14), 'center');
  });
}

interface WaveOptions {
  /** Pairs of point indices joined by a dashed line, labelled with |leg2| / |leg1|. */
  ratios?: { from: number; to: number; num: [number, number]; den: [number, number] }[];
  /** Triangles to fill, by point index. */
  fills?: [number, number, number][];
  /** Lines through two points, extended to the right (necklines, triangle sides). */
  extend?: [number, number][];
}

function waveTool(
  id: ToolId,
  title: string,
  group: ToolGroup,
  names: readonly string[],
  opts: WaveOptions = {},
): ToolDef {
  return {
    id,
    label: title,
    group,
    clicks: names.length,
    draw(c) {
      const { pts, data } = c;
      for (const [i, j, k] of opts.fills ?? []) {
        const tri = [pts[i], pts[j], pts[k]];
        if (tri.every(Boolean)) fillPolygon(c.ctx, tri as Px[], fillOf(c, 0.12));
      }
      stroke(c.ctx, c.style);
      polyline(c.ctx, pts);
      for (const [i, j] of opts.extend ?? []) {
        const a = pts[i];
        const b = pts[j];
        if (!a || !b) continue;
        c.ctx.setLineDash([5, 4]);
        const seg = clipLine(a, b, c.rect, false, true);
        if (seg) line(c.ctx, seg[0], seg[1]);
      }
      for (const r of opts.ratios ?? []) {
        const a = pts[r.from];
        const b = pts[r.to];
        const n0 = data[r.num[0]];
        const n1 = data[r.num[1]];
        const d0 = data[r.den[0]];
        const d1 = data[r.den[1]];
        if (!a || !b || !n0 || !n1 || !d0 || !d1) continue;
        stroke(c.ctx, { ...c.style, width: 1, dash: 'dashed' });
        line(c.ctx, a, b);
        const m = mid(a, b);
        if (labelsOn(c))
          label(c, ratio(n1.price - n0.price, d1.price - d0.price), m.x, m.y, 'center');
      }
      pointLabels(c, names);
    },
    hit: ({ pts, p, tol }) => nearPolyline(p, pts, tol),
  };
}

const leg = (a: number, b: number): [number, number] => [a, b];

// ---------------------------------------------------------------- shapes

const ellipseTool: ToolDef = {
  id: 'ellipse',
  label: 'Ellipse',
  group: 'shapes',
  clicks: 2,
  draw(c) {
    const [a, b] = c.pts;
    if (!a || !b) return;
    const r = rectFrom(a, b);
    const centre = mid(a, b);
    ellipse(c.ctx, centre, (r.right - r.left) / 2, (r.bottom - r.top) / 2);
    c.ctx.fillStyle = fillOf(c, 0.12);
    c.ctx.fill();
    stroke(c.ctx, c.style);
    c.ctx.stroke();
  },
  hit({ pts: [a, b], p, tol }) {
    if (!a || !b) return false;
    const r = rectFrom(a, b);
    const rx = (r.right - r.left) / 2;
    const ry = (r.bottom - r.top) / 2;
    const centre = mid(a, b);
    if (rx <= 0 || ry <= 0) return false;
    return Math.hypot((p.x - centre.x) / rx, (p.y - centre.y) / ry) <= 1 + tol / Math.min(rx, ry);
  },
};

const circleTool: ToolDef = {
  id: 'circle',
  label: 'Circle',
  group: 'shapes',
  clicks: 2,
  draw(c) {
    const [a, b] = c.pts;
    if (!a || !b) return;
    const r = Math.hypot(b.x - a.x, b.y - a.y);
    ellipse(c.ctx, a, r, r);
    c.ctx.fillStyle = fillOf(c, 0.12);
    c.ctx.fill();
    stroke(c.ctx, c.style);
    c.ctx.stroke();
  },
  hit: ({ pts: [a, b], p, tol }) =>
    !!a && !!b && Math.hypot(p.x - a.x, p.y - a.y) <= Math.hypot(b.x - a.x, b.y - a.y) + tol,
};

const triangleTool: ToolDef = {
  id: 'triangle',
  label: 'Triangle',
  group: 'shapes',
  clicks: 3,
  draw(c) {
    const { pts } = c;
    if (pts.length === 3) fillPolygon(c.ctx, pts, fillOf(c, 0.12));
    stroke(c.ctx, c.style);
    polyline(c.ctx, pts.length === 3 ? [...pts, pts[0]!] : pts);
  },
  hit({ pts, p, tol }) {
    if (pts.length < 3) return nearPolyline(p, pts, tol);
    const [a, b, q] = pts as [Px, Px, Px];
    if (nearPolyline(p, [a, b, q, a], tol)) return true;
    // Inside: same side of all three edges.
    const side = (u: Px, v: Px) => (v.x - u.x) * (p.y - u.y) - (v.y - u.y) * (p.x - u.x);
    const s = [side(a, b), side(b, q), side(q, a)];
    return s.every((v) => v >= 0) || s.every((v) => v <= 0);
  },
};

/** Minimum pointer travel (px) between two brush samples. */
export const BRUSH_STEP = 3;
/** Points kept per stroke (the layout schema's limit). */
export const BRUSH_MAX_POINTS = 400;

const brush: ToolDef = {
  id: 'brush',
  label: 'Brush',
  group: 'shapes',
  clicks: 2,
  freehand: true,
  anchors: false,
  draw(c) {
    stroke(c.ctx, c.style);
    c.ctx.lineCap = 'round';
    c.ctx.lineJoin = 'round';
    polyline(c.ctx, c.pts);
  },
  hit: ({ pts, p, tol }) => nearPolyline(p, pts, tol),
};

// ---------------------------------------------------------------- annotations

function textBox(c: DrawContext, text: string, at: Px, align: 'center' | 'left' = 'center') {
  const { ctx } = c;
  const t = textStyle(c, 12);
  const h = t.size + 10;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = t.font;
  const w = ctx.measureText(text).width + 12;
  const left = align === 'center' ? at.x - w / 2 : at.x;
  // The box takes the drawing (or fill) color; the text color option colors the text.
  ctx.fillStyle = c.drawing.options?.fillColor ?? c.style.color;
  ctx.beginPath();
  ctx.roundRect(left, at.y - h / 2, w, h, 4);
  ctx.fill();
  ctx.fillStyle = c.drawing.options?.textColor ?? '#fff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + 6, at.y);
  ctx.restore();
  return { left, right: left + w, top: at.y - h / 2, bottom: at.y + h / 2 };
}

const textWidth = (text: string) => text.length * 6.8 + 12;

const callout: ToolDef = {
  id: 'callout',
  label: 'Callout',
  group: 'annotation',
  clicks: 2,
  defaultText: 'Callout',
  draw(c) {
    const [a, b] = c.pts;
    if (!a) return;
    if (!b) {
      textBox(c, c.drawing.text || 'Callout', a);
      return;
    }
    stroke(c.ctx, { ...c.style, dash: 'solid' });
    line(c.ctx, a, b);
    c.ctx.fillStyle = c.style.color;
    c.ctx.beginPath();
    c.ctx.arc(a.x, a.y, 3, 0, Math.PI * 2);
    c.ctx.fill();
    textBox(c, c.drawing.text || 'Callout', b);
  },
  hit({ pts: [a, b], p, tol, drawing }) {
    if (!a || !b) return false;
    const w = textWidth(drawing.text || 'Callout');
    return (
      distToSegment(p, a, b) <= tol ||
      inRect(p, { left: b.x - w / 2, right: b.x + w / 2, top: b.y - 11, bottom: b.y + 11 }, tol)
    );
  },
};

const priceLabel: ToolDef = {
  id: 'price-label',
  label: 'Price label',
  group: 'annotation',
  clicks: 1,
  draw(c) {
    const [a] = c.pts;
    const [d] = c.data;
    if (!a || !d) return;
    const { ctx } = c;
    ctx.fillStyle = c.style.color;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(a.x + 8, a.y - 8);
    ctx.lineTo(a.x + 8, a.y + 8);
    ctx.closePath();
    ctx.fill();
    textBox(c, c.formatPrice(d.price), { x: a.x + 8, y: a.y }, 'left');
  },
  hit: ({ pts: [a], p, tol }) =>
    !!a && inRect(p, { left: a.x, right: a.x + 90, top: a.y - 11, bottom: a.y + 11 }, tol),
};

function marker(id: ToolId, title: string, kind: 'up' | 'down' | 'flag'): ToolDef {
  return {
    id,
    label: title,
    group: 'annotation',
    clicks: 1,
    defaultText: '',
    draw(c) {
      const [a] = c.pts;
      if (!a) return;
      const { ctx } = c;
      const color = kind === 'up' ? c.colors.up : kind === 'down' ? c.colors.down : c.style.color;
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.setLineDash([]);
      ctx.beginPath();
      if (kind === 'flag') {
        ctx.lineWidth = 1.5;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(a.x, a.y - 24);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(a.x, a.y - 24);
        ctx.lineTo(a.x + 14, a.y - 19);
        ctx.lineTo(a.x, a.y - 14);
        ctx.closePath();
        ctx.fill();
      } else {
        // The tip sits on the point; the arrow body is below (up) or above (down).
        const s = kind === 'up' ? 1 : -1;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(a.x + 8, a.y + 9 * s);
        ctx.lineTo(a.x + 3, a.y + 9 * s);
        ctx.lineTo(a.x + 3, a.y + 20 * s);
        ctx.lineTo(a.x - 3, a.y + 20 * s);
        ctx.lineTo(a.x - 3, a.y + 9 * s);
        ctx.lineTo(a.x - 8, a.y + 9 * s);
        ctx.closePath();
        ctx.fill();
      }
      if (c.drawing.text) {
        const y = kind === 'down' ? a.y - 32 : kind === 'flag' ? a.y + 12 : a.y + 32;
        textBox(c, c.drawing.text, { x: a.x, y });
      }
    },
    hit({ pts: [a], p, tol }) {
      if (!a) return false;
      const box =
        kind === 'flag'
          ? { left: a.x - 2, right: a.x + 14, top: a.y - 24, bottom: a.y }
          : kind === 'up'
            ? { left: a.x - 8, right: a.x + 8, top: a.y, bottom: a.y + 20 }
            : { left: a.x - 8, right: a.x + 8, top: a.y - 20, bottom: a.y };
      return inRect(p, box, tol);
    },
  };
}

// ---------------------------------------------------------------- registry

export const MORE_TOOLS: ToolDef[] = [
  fixedRangeVolumeProfile,
  trendAngle,
  infoLine,
  pitchfork('pitchfork', 'Pitchfork', 'andrews'),
  pitchfork('schiff-pitchfork', 'Schiff pitchfork', 'schiff'),
  pitchfork('modified-schiff-pitchfork', 'Modified Schiff pitchfork', 'modified-schiff'),
  ellipseTool,
  circleTool,
  triangleTool,
  brush,
  fibExtension,
  fibChannel,
  fibFan,
  fibTimeZone,
  fibCircles,
  gannBox,
  gannFan,
  waveTool('xabcd', 'XABCD pattern', 'patterns', ['X', 'A', 'B', 'C', 'D'], {
    fills: [
      [0, 1, 2],
      [2, 3, 4],
    ],
    ratios: [
      { from: 0, to: 2, num: leg(1, 2), den: leg(0, 1) },
      { from: 1, to: 3, num: leg(2, 3), den: leg(1, 2) },
      { from: 2, to: 4, num: leg(3, 4), den: leg(2, 3) },
      { from: 0, to: 4, num: leg(1, 4), den: leg(0, 1) },
    ],
  }),
  waveTool('abcd', 'ABCD pattern', 'patterns', ['A', 'B', 'C', 'D'], {
    ratios: [
      { from: 0, to: 2, num: leg(1, 2), den: leg(0, 1) },
      { from: 1, to: 3, num: leg(2, 3), den: leg(1, 2) },
    ],
  }),
  waveTool(
    'head-shoulders',
    'Head and shoulders',
    'patterns',
    ['', 'Left shoulder', '', 'Head', '', 'Right shoulder', ''],
    {
      fills: [
        [0, 1, 2],
        [2, 3, 4],
        [4, 5, 6],
      ],
      extend: [[2, 4]],
    },
  ),
  waveTool('triangle-pattern', 'Triangle pattern', 'patterns', ['A', 'B', 'C', 'D'], {
    extend: [
      [0, 2],
      [1, 3],
    ],
  }),
  waveTool('three-drives', 'Three drives pattern', 'patterns', ['', '1', '', '2', '', '3', '']),
  waveTool('elliott-impulse', 'Elliott impulse wave (12345)', 'patterns', [
    '0',
    '1',
    '2',
    '3',
    '4',
    '5',
  ]),
  waveTool('elliott-correction', 'Elliott correction wave (ABC)', 'patterns', ['0', 'A', 'B', 'C']),
  waveTool('elliott-triangle', 'Elliott triangle wave (ABCDE)', 'patterns', [
    '0',
    'A',
    'B',
    'C',
    'D',
    'E',
  ]),
  waveTool('elliott-combo', 'Elliott double combo (WXY)', 'patterns', ['0', 'W', 'X', 'Y']),
  callout,
  priceLabel,
  marker('arrow-up', 'Arrow mark up', 'up'),
  marker('arrow-down', 'Arrow mark down', 'down'),
  marker('flag', 'Flag', 'flag'),
];
