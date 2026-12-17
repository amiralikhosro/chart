/**
 * Horizontal axis: bar spacing and right offset over logical (fractional) bar indices.
 * Index `i` is the i-th bar; indices past the last bar are empty future slots. Pure.
 */

export const MIN_SPACING = 0.5;
export const MAX_SPACING = 60;
export const DEFAULT_SPACING = 8;
export const DEFAULT_RIGHT_OFFSET = 8;

export interface LogicalRange {
  from: number;
  to: number;
}

export class TimeScale {
  /** Pixels per bar. */
  spacing = DEFAULT_SPACING;
  /** Empty bar slots between the last bar and the right edge (may be fractional/negative). */
  rightOffset = DEFAULT_RIGHT_OFFSET;
  /** Plot width (px). */
  width = 0;
  /** Bars in the data. */
  count = 0;

  private get last(): number {
    return this.count - 1;
  }

  /** Centre x of a logical index; fractional indices interpolate exactly. */
  toX(logical: number): number {
    return this.width - (this.last + this.rightOffset - logical) * this.spacing - this.spacing / 2;
  }

  toLogical(x: number): number {
    return this.last + this.rightOffset - (this.width - this.spacing / 2 - x) / this.spacing;
  }

  visible(): LogicalRange {
    return { from: this.toLogical(0), to: this.toLogical(this.width) };
  }

  /**
   * One more bar at the end. The view follows it, unless the user scrolled back so far that
   * the last bar is off screen: then the same bars stay in view.
   */
  append(): void {
    if (this.rightOffset < -0.5) this.rightOffset -= 1;
    this.count++;
  }

  /** Show bars `from..to` edge to edge (half a bar of air on each side). */
  setVisible(range: LogicalRange): void {
    const bars = Math.max(1, range.to - range.from + 1);
    if (this.width > 0) this.spacing = clamp(this.width / bars, MIN_SPACING, MAX_SPACING);
    // Centre the range (exactly edge to edge unless the spacing hit a limit).
    const centre = (range.from + range.to) / 2;
    this.rightOffset = centre - this.last + (this.width / this.spacing - 1) / 2;
    this.clampOffset();
  }

  /** Scroll by a pixel delta (positive = content moves right, i.e. back in time). */
  scrollPx(dx: number): void {
    this.rightOffset -= dx / this.spacing;
    this.clampOffset();
  }

  /** Zoom around an x position: the bar under it stays under it. `factor` > 1 zooms in. */
  zoomAt(x: number, factor: number): void {
    const anchor = this.toLogical(x);
    this.spacing = clamp(this.spacing * factor, MIN_SPACING, MAX_SPACING);
    // Solve toX(anchor) == x for the right offset.
    this.rightOffset = anchor - this.last + (this.width - this.spacing / 2 - x) / this.spacing;
    this.clampOffset();
  }

  /**
   * Keeps some data on screen: at most all but ~2 bars may scroll out on either side, so the
   * user can't lose the chart in empty space.
   */
  clampOffset(): void {
    if (this.width <= 0 || this.count === 0) return;
    const visibleBars = this.width / this.spacing;
    const keep = Math.min(2, this.count);
    const maxOffset = visibleBars - keep; // last bar near the left edge
    const minOffset = -(this.count - keep); // first bar near the right edge
    this.rightOffset = clamp(this.rightOffset, minOffset, Math.max(minOffset, maxOffset));
  }
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
