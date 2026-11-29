import { describe, expect, it } from 'vitest';
import { TimeMap } from './time-map';

const H = 3600;
const times = [0, H, 2 * H, 3 * H, 5 * H /* gap */, 6 * H];

describe('TimeMap', () => {
  const m = new TimeMap(times);

  it('maps bar times to their index', () => {
    expect(m.timeToLogical(2 * H)).toBe(2);
    expect(m.timeToLogical(6 * H)).toBe(5);
  });

  it('interpolates between bars (e.g. an intraday point on a daily chart)', () => {
    expect(m.timeToLogical(H / 2)).toBe(0.5);
    expect(m.timeToLogical(4 * H)).toBe(3.5); // inside the gap
  });

  it('extrapolates past either end with the median step, ignoring gaps', () => {
    expect(m.timeToLogical(8 * H)).toBe(7);
    expect(m.timeToLogical(-2 * H)).toBe(-2);
  });

  it('snaps logical positions to bar times, extrapolating outside the data', () => {
    expect(m.logicalToTime(1.4)).toBe(H);
    expect(m.logicalToTime(3.6)).toBe(5 * H);
    expect(m.logicalToTime(7)).toBe(8 * H);
    expect(m.logicalToTime(-1)).toBe(-H);
  });

  it('round-trips bar times', () => {
    for (const t of times) expect(m.logicalToTime(m.timeToLogical(t)!)).toBe(t);
  });

  it('handles empty data', () => {
    const e = new TimeMap([]);
    expect(e.timeToLogical(5)).toBeNull();
    expect(e.logicalToTime(1)).toBeNull();
  });
});
