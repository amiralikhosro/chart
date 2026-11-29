import { describe, expect, it } from 'vitest';
import { placeText } from './draw-utils';

describe('placeText', () => {
  const box = [
    { x: 100, y: 50 },
    { x: 300, y: 150 },
  ];
  it('puts text in the nine positions of a box, inside its edges', () => {
    expect(placeText('box', box, 'left', 'top', 10, 1)).toEqual({ x: 106, y: 61, align: 'left' });
    expect(placeText('box', box, 'center', 'middle', 10, 1)).toEqual({
      x: 200,
      y: 100,
      align: 'center',
    });
    expect(placeText('box', box, 'right', 'bottom', 10, 1)).toEqual({
      x: 294,
      y: 139,
      align: 'right',
    });
  });

  it('follows a line: start/middle/end, above/on/below', () => {
    const seg = [
      { x: 300, y: 0 },
      { x: 100, y: 100 }, // drawn right-to-left: still left end first
    ];
    expect(placeText('segment', seg, 'left', 'middle', 10, 1)).toMatchObject({ x: 100, y: 100 });
    expect(placeText('segment', seg, 'center', 'top', 10, 1)!.y).toBeLessThan(50);
    expect(placeText('segment', seg, 'right', 'bottom', 10, 1)).toMatchObject({
      x: 300,
      align: 'right',
    });
  });

  it('moves with the drawing (pure function of its points)', () => {
    const moved = box.map((p) => ({ x: p.x + 40, y: p.y - 20 }));
    const a = placeText('box', box, 'center', 'top', 12, 2)!;
    const b = placeText('box', moved, 'center', 'top', 12, 2)!;
    expect([b.x - a.x, b.y - a.y]).toEqual([40, -20]);
  });

  it('places around a single point; left means the text ends at the point', () => {
    expect(placeText('point', [{ x: 50, y: 50 }], 'left', 'middle', 10, 1, 0)).toEqual({
      x: 50,
      y: 50,
      align: 'right',
    });
  });
});
