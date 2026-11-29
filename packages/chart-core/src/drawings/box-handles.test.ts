import { describe, expect, it } from 'vitest';
import { applyBoxHandle, boxCursor, boxHandlePx, boxHandles } from './box-handles';

const pts = [
  { time: 100, price: 10 },
  { time: 200, price: 20 },
];

describe('box handles', () => {
  it('side handles resize one axis and keep the opposite edge', () => {
    const right = { x: 1, y: null } as const;
    expect(applyBoxHandle(pts, right, { time: 300, price: 99 })).toEqual([
      { time: 100, price: 10 },
      { time: 300, price: 20 },
    ]);
    const bottom = { x: null, y: 0 } as const;
    expect(applyBoxHandle(pts, bottom, { time: 999, price: 5 })).toEqual([
      { time: 100, price: 5 },
      { time: 200, price: 20 },
    ]);
  });

  it('corner handles resize both axes from the opposite corner', () => {
    expect(applyBoxHandle(pts, { x: 0, y: 1 }, { time: 50, price: 30 })).toEqual([
      { time: 50, price: 10 },
      { time: 200, price: 30 },
    ]);
  });

  it('places handles at corners and edge midpoints with matching cursors', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 100, y: 50 };
    expect(boxHandles('xy')).toHaveLength(8);
    expect(boxHandles('x')).toHaveLength(2);
    expect(boxHandlePx({ x: 0, y: null }, a, b)).toEqual({ x: 0, y: 25 });
    expect(boxCursor({ x: 0, y: null }, a, b)).toBe('ew-resize');
    expect(boxCursor({ x: 0, y: 0 }, a, b)).toBe('nwse-resize');
    expect(boxCursor({ x: 1, y: 0 }, a, b)).toBe('nesw-resize');
  });
});
