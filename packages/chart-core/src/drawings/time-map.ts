/**
 * Maps UNIX-second times to fractional logical bar indices and back, for drawing points.
 * Inside the data, times between bars interpolate linearly (a 1h point on a 1D chart);
 * outside, positions extrapolate with the median bar step (gaps don't skew it).
 */
export class TimeMap {
  private readonly step: number;

  constructor(private readonly times: readonly number[]) {
    this.step = medianStep(times);
  }

  get length(): number {
    return this.times.length;
  }

  timeToLogical(time: number): number | null {
    const t = this.times;
    const n = t.length;
    if (n === 0) return null;
    const first = t[0]!;
    const last = t[n - 1]!;
    if (time <= first) return (time - first) / this.step;
    if (time >= last) return n - 1 + (time - last) / this.step;
    // Largest i with t[i] <= time.
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (t[mid]! <= time) lo = mid;
      else hi = mid;
    }
    const a = t[lo]!;
    const b = t[hi]!;
    return lo + (time - a) / (b - a);
  }

  /** Time at a logical index, snapped to the nearest bar slot (real or extrapolated). */
  logicalToTime(logical: number): number | null {
    const n = this.times.length;
    if (n === 0) return null;
    const i = Math.round(logical);
    if (i < 0) return this.times[0]! + i * this.step;
    if (i > n - 1) return this.times[n - 1]! + (i - (n - 1)) * this.step;
    return this.times[i]!;
  }

  /** Time at a fractional logical index, interpolated inside and extrapolated outside. */
  logicalToTimeExact(logical: number): number | null {
    const n = this.times.length;
    if (n === 0 || !Number.isFinite(logical)) return null;
    if (logical <= 0) return this.times[0]! + logical * this.step;
    if (logical >= n - 1) return this.times[n - 1]! + (logical - (n - 1)) * this.step;
    const lo = Math.floor(logical);
    const a = this.times[lo]!;
    const b = this.times[lo + 1]!;
    return a + (b - a) * (logical - lo);
  }

  /** Bar index under a logical position, when it is a real bar. */
  barIndex(logical: number): number | null {
    const i = Math.round(logical);
    return i >= 0 && i < this.times.length ? i : null;
  }
}

function medianStep(times: readonly number[]): number {
  if (times.length < 2) return 60;
  const diffs: number[] = [];
  // A recent sample is enough and keeps this O(1) for long histories.
  for (let i = Math.max(1, times.length - 200); i < times.length; i++) {
    diffs.push(times[i]! - times[i - 1]!);
  }
  diffs.sort((a, b) => a - b);
  return diffs[diffs.length >> 1] || 60;
}
