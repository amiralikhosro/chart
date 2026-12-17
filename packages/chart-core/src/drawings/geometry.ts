export interface Px {
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function distToSegment(p: Px, a: Px, b: Px): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Clips the line through a→b to `rect`. `extendStart`/`extendEnd` extend past a / past b.
 * Returns the visible segment, or null when it misses the rect.
 */
export function clipLine(
  a: Px,
  b: Px,
  rect: Rect,
  extendStart: boolean,
  extendEnd: boolean,
): [Px, Px] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return null;
  // Parametric p(t) = a + t·(b - a); Liang–Barsky over the allowed t range.
  let t0 = extendStart ? -Infinity : 0;
  let t1 = extendEnd ? Infinity : 1;
  const edges: [number, number][] = [
    [-dx, a.x - rect.left],
    [dx, rect.right - a.x],
    [-dy, a.y - rect.top],
    [dy, rect.bottom - a.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return null;
  }
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return [
    { x: a.x + t0 * dx, y: a.y + t0 * dy },
    { x: a.x + t1 * dx, y: a.y + t1 * dy },
  ];
}

/**
 * Indices of the points that keep a line's shape within `tolerance` px (Douglas-Peucker): the
 * first and last always, and every point that would lie further from the line without it.
 */
export function simplify(points: readonly Px[], tolerance: number): number[] {
  if (points.length < 3) return points.map((_, i) => i);
  const keep = new Set([0, points.length - 1]);
  const todo: [number, number][] = [[0, points.length - 1]];
  for (let range = todo.pop(); range; range = todo.pop()) {
    const [a, b] = range;
    let far = -1;
    let most = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = distToSegment(points[i]!, points[a]!, points[b]!);
      if (d > most) [far, most] = [i, d];
    }
    if (far < 0) continue;
    keep.add(far);
    todo.push([a, far], [far, b]);
  }
  return [...keep].sort((a, b) => a - b);
}

export function inRect(p: Px, r: Rect, tol = 0): boolean {
  return p.x >= r.left - tol && p.x <= r.right + tol && p.y >= r.top - tol && p.y <= r.bottom + tol;
}

export function rectFrom(a: Px, b: Px): Rect {
  return {
    left: Math.min(a.x, b.x),
    right: Math.max(a.x, b.x),
    top: Math.min(a.y, b.y),
    bottom: Math.max(a.y, b.y),
  };
}

/** Distance from p to the rectangle's border (0 on the edge). */
export function distToRectBorder(p: Px, r: Rect): number {
  const corners: Px[] = [
    { x: r.left, y: r.top },
    { x: r.right, y: r.top },
    { x: r.right, y: r.bottom },
    { x: r.left, y: r.bottom },
  ];
  return Math.min(...corners.map((c, i) => distToSegment(p, c, corners[(i + 1) % 4]!)));
}

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;

/** Fibonacci retracement prices from the first point (level 1) to the second (level 0). */
export function fibPrices(
  p1: number,
  p2: number,
  levels: readonly number[] = FIB_LEVELS,
  log = false,
): { level: number; price: number }[] {
  // "Levels based on log scale": ratios of log prices (positive prices only).
  if (log && p1 > 0 && p2 > 0) {
    const l1 = Math.log(p1);
    const l2 = Math.log(p2);
    return levels.map((level) => ({ level, price: Math.exp(l2 + (l1 - l2) * level) }));
  }
  return levels.map((level) => ({ level, price: p2 + (p1 - p2) * level }));
}

/**
 * The third point of a parallel channel defines the offset of the second line: the
 * vertical (price) offset between p3 and the base line at p3's x.
 */
export function channelOffset(a: Px, b: Px, c: Px): number {
  if (b.x === a.x) return c.x - a.x;
  const yAtC = a.y + ((c.x - a.x) * (b.y - a.y)) / (b.x - a.x);
  return c.y - yAtC;
}
