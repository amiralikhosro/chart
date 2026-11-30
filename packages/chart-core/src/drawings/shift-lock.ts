import type { DrawingPoint } from './model';

/**
 * Shift while placing or dragging a point of a segment tool: lock it to the horizontal line
 * through its neighbour (same price, the pointer's time). The neighbour is the previous
 * point, or the next one for the first point. With no neighbour yet the point is unchanged.
 * Pure: the magnet has already moved `point`/the neighbour; only the price is overridden.
 */
export function shiftLockPoint(
  points: readonly DrawingPoint[],
  index: number,
  point: DrawingPoint,
): DrawingPoint {
  const ref = points[index - 1] ?? points[index + 1];
  return ref ? { time: point.time, price: ref.price } : point;
}
