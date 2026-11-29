import type { DrawingPoint } from './model';
import type { Px } from './geometry';

/**
 * A resize handle of a two-point box (rectangle, ranges, fixed range profile). `x`/`y` say
 * which point's time / price follows the pointer (null: that axis is not resized). The
 * other point's coordinates stay put, so the opposite edge or corner is the anchor.
 */
export interface BoxHandle {
  x: 0 | 1 | null;
  y: 0 | 1 | null;
}

/** Which axes a tool's box resizes on. */
export type BoxAxes = 'xy' | 'x';

const CORNERS: BoxHandle[] = [
  { x: 0, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: 1, y: 0 },
];
const X_EDGES: BoxHandle[] = [
  { x: 0, y: null },
  { x: 1, y: null },
];
const Y_EDGES: BoxHandle[] = [
  { x: null, y: 0 },
  { x: null, y: 1 },
];

export function boxHandles(axes: BoxAxes): BoxHandle[] {
  return axes === 'x' ? X_EDGES : [...CORNERS, ...X_EDGES, ...Y_EDGES];
}

/** Screen position of a handle: corners, or the middle of an edge. */
export function boxHandlePx(h: BoxHandle, a: Px, b: Px): Px {
  const xs = [a.x, b.x];
  const ys = [a.y, b.y];
  return {
    x: h.x === null ? (a.x + b.x) / 2 : xs[h.x]!,
    y: h.y === null ? (a.y + b.y) / 2 : ys[h.y]!,
  };
}

/** The box's points after dragging handle `h` to `to` (from the points at drag start). */
export function applyBoxHandle(
  points: readonly DrawingPoint[],
  h: BoxHandle,
  to: DrawingPoint,
): DrawingPoint[] {
  const out = points.map((p) => ({ ...p }));
  if (h.x !== null && out[h.x]) out[h.x]!.time = to.time;
  if (h.y !== null && out[h.y]) out[h.y]!.price = to.price;
  return out;
}

/** Resize cursor for a handle, from how the box lies on screen. */
export function boxCursor(h: BoxHandle, a: Px, b: Px): string {
  if (h.y === null) return 'ew-resize';
  if (h.x === null) return 'ns-resize';
  const p = boxHandlePx(h, a, b);
  const opposite = boxHandlePx({ x: h.x === 0 ? 1 : 0, y: h.y === 0 ? 1 : 0 }, a, b);
  // Same sign of dx and dy: the handle sits top-left or bottom-right of its opposite.
  return (p.x - opposite.x) * (p.y - opposite.y) > 0 ? 'nwse-resize' : 'nesw-resize';
}
