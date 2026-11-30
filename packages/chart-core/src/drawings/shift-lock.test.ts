import { describe, expect, it } from 'vitest';
import { shiftLockPoint } from './shift-lock';
import { TOOLS } from './tools';

const p = (time: number, price: number) => ({ time, price });

describe('shiftLockPoint', () => {
  it('keeps the previous point’s price and the pointer’s time while placing', () => {
    expect(shiftLockPoint([p(10, 100)], 1, p(50, 123))).toEqual(p(50, 100));
  });

  it('uses the latest vertex of a multi-point drawing', () => {
    expect(shiftLockPoint([p(10, 100), p(20, 140)], 2, p(30, 99))).toEqual(p(30, 140));
  });

  it('leaves the first point alone', () => {
    expect(shiftLockPoint([], 0, p(5, 77))).toEqual(p(5, 77));
  });

  it('while dragging an anchor, locks to the previous point, or the next for the first', () => {
    const pts = [p(10, 100), p(20, 140), p(30, 90)];
    expect(shiftLockPoint(pts, 1, p(25, 55))).toEqual(p(25, 100));
    expect(shiftLockPoint(pts, 0, p(5, 55))).toEqual(p(5, 140));
  });

  it('is offered by the segment tools and the path, not by shapes', () => {
    const locked = TOOLS.filter((t) => t.shiftLock).map((t) => t.id);
    expect(locked.sort()).toEqual(
      ['arrow', 'extended-line', 'info-line', 'path', 'ray', 'trend-angle', 'trend-line'].sort(),
    );
  });
});
