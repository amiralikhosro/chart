import type { ChartApi } from './engine/types';

/**
 * Counted holds: overlapping gestures (a drawing drag, a price-line drag) share one
 * suspension, and navigation comes back only when the last one is released. Each release
 * function is idempotent.
 */
export class Holds {
  private n = 0;

  get active(): boolean {
    return this.n > 0;
  }

  hold(): () => void {
    this.n++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.n = Math.max(0, this.n - 1);
    };
  }
}

/**
 * Turns chart pan/zoom (drag, wheel, pinch, axis drags) off while a gesture of ours owns
 * the pointer. Returns the release function.
 */
export function suspendInteraction(chart: Pick<ChartApi, 'suspendInteraction'>): () => void {
  return chart.suspendInteraction();
}
