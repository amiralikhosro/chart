import type { IChartApi } from 'lightweight-charts';

/** Chart navigation as configured: wheel/drag pan and zoom, price/time axis drag to scale. */
export const SCROLL = {
  mouseWheel: true,
  pressedMouseMove: true,
  horzTouchDrag: true,
  vertTouchDrag: true,
} as const;
export const SCALE = {
  mouseWheel: true,
  pinch: true,
  // Drag the price axis vertically (or the time axis sideways) to zoom it.
  axisPressedMouseMove: { time: true, price: true },
  axisDoubleClickReset: { time: true, price: true },
} as const;

const holds = new WeakMap<IChartApi, number>();

/**
 * Turns chart pan/zoom off while a gesture of ours (drawing, line drag) owns the pointer.
 * Counted: overlapping gestures share one suspension, and the last release restores the
 * full configuration above (never a snapshot that may itself have been suspended).
 * Returns the release function (idempotent).
 */
export function suspendInteraction(chart: IChartApi): () => void {
  const n = holds.get(chart) ?? 0;
  if (n === 0) chart.applyOptions({ handleScroll: false, handleScale: false });
  holds.set(chart, n + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holds.get(chart) ?? 1) - 1;
    holds.set(chart, left);
    if (left === 0) chart.applyOptions({ handleScroll: SCROLL, handleScale: SCALE });
  };
}
