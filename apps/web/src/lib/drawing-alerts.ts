import { effectiveExtension, type Drawing } from '@repo/chart-core';
import type { AlertLine } from '@repo/types';

/** Drawing tools whose line an alert can follow. */
export const LINE_ALERT_TOOLS = new Set(['trend-line', 'ray', 'extended-line', 'info-line']);

/**
 * The alert line of a drawn trend line, ray or extended line: points in time order, and the
 * extension the drawing shows (a ray continues past its second point, whichever side that
 * is, unless the drawing sets extend left/right itself). Null for other tools and for vertical lines (no single price at a time).
 */
export function lineFromDrawing(d: Pick<Drawing, 'tool' | 'points' | 'options'>): AlertLine | null {
  const [a, b] = d.points;
  if (!a || !b || !LINE_ALERT_TOOLS.has(d.tool) || a.time === b.time) return null;
  if (!(a.price > 0) || !(b.price > 0)) return null;
  const forward = a.time < b.time;
  const [first, second] = forward ? [a, b] : [b, a];
  // The extension the drawing shows (its own left/right settings, else the tool's default).
  const { left, right } = effectiveExtension(d);
  const extend: AlertLine['extend'] = left ? (right ? 'both' : 'left') : right ? 'right' : 'none';
  return {
    t1: Math.round(first.time),
    p1: first.price,
    t2: Math.round(second.time),
    p2: second.price,
    extend,
  };
}
