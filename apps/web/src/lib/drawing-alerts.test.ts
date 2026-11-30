import { describe, expect, it } from 'vitest';
import { lineLevelAt } from '@repo/types';
import { lineFromDrawing } from './drawing-alerts';

const pts = (a: [number, number], b: [number, number]) => [
  { time: a[0], price: a[1] },
  { time: b[0], price: b[1] },
];

describe('lineFromDrawing', () => {
  it('orders points in time and keeps the drawn extension', () => {
    expect(lineFromDrawing({ tool: 'trend-line', points: pts([200, 20], [100, 10]) })).toEqual({
      t1: 100,
      p1: 10,
      t2: 200,
      p2: 20,
      extend: 'none',
    });
    // A ray drawn right-to-left continues to the left of its second point.
    expect(lineFromDrawing({ tool: 'ray', points: pts([200, 20], [100, 10]) })?.extend).toBe(
      'left',
    );
    expect(lineFromDrawing({ tool: 'ray', points: pts([100, 10], [200, 20]) })?.extend).toBe(
      'right',
    );
    expect(
      lineFromDrawing({ tool: 'extended-line', points: pts([100, 10], [200, 20]) })?.extend,
    ).toBe('both');
  });

  it("follows the drawing's own extend left/right", () => {
    const points = pts([100, 10], [200, 20]);
    expect(
      lineFromDrawing({ tool: 'trend-line', points, options: { extendRight: true } })?.extend,
    ).toBe('right');
    expect(
      lineFromDrawing({
        tool: 'info-line',
        points,
        options: { extendLeft: true, extendRight: true },
      })?.extend,
    ).toBe('both');
    expect(
      lineFromDrawing({ tool: 'extended-line', points, options: { extendLeft: false } })?.extend,
    ).toBe('right');
  });

  it('refuses other tools and vertical lines', () => {
    expect(lineFromDrawing({ tool: 'rectangle', points: pts([1, 1], [2, 2]) })).toBeNull();
    expect(lineFromDrawing({ tool: 'trend-line', points: pts([5, 1], [5, 2]) })).toBeNull();
  });

  it('gives the level the server will test', () => {
    const l = lineFromDrawing({ tool: 'ray', points: pts([100, 10], [200, 20]) })!;
    expect(lineLevelAt(l, 150)).toBe(15);
    expect(lineLevelAt(l, 400)).toBe(40);
    expect(lineLevelAt(l, 50)).toBeNull();
  });
});
