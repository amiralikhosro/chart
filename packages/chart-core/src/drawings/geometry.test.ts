import { describe, expect, it } from 'vitest';
import {
  channelOffset,
  clipLine,
  distToRectBorder,
  distToSegment,
  fibPrices,
  rectFrom,
  simplify,
} from './geometry';

const rect = { left: 0, top: 0, right: 100, bottom: 100 };

describe('geometry', () => {
  it('measures distance to a segment, clamped at its ends', () => {
    expect(distToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3);
    expect(distToSegment({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5);
  });

  it('clips segments, rays and lines to the pane', () => {
    const a = { x: 20, y: 50 };
    const b = { x: 40, y: 50 };
    expect(clipLine(a, b, rect, false, false)).toEqual([a, b]);
    expect(clipLine(a, b, rect, false, true)).toEqual([a, { x: 100, y: 50 }]);
    expect(clipLine(a, b, rect, true, true)).toEqual([
      { x: 0, y: 50 },
      { x: 100, y: 50 },
    ]);
    expect(clipLine({ x: 150, y: 10 }, { x: 160, y: 20 }, rect, false, false)).toBeNull();
  });

  it('hit-tests rectangle borders', () => {
    const r = rectFrom({ x: 60, y: 60 }, { x: 10, y: 10 });
    expect(r).toEqual({ left: 10, top: 10, right: 60, bottom: 60 });
    expect(distToRectBorder({ x: 35, y: 12 }, r)).toBe(2);
    expect(distToRectBorder({ x: 35, y: 35 }, r)).toBe(25);
  });

  it('computes fib levels from the first point (1) to the second (0)', () => {
    const levels = fibPrices(200, 100);
    expect(levels[0]).toEqual({ level: 0, price: 100 });
    expect(levels.at(-1)).toEqual({ level: 1, price: 200 });
    expect(levels.find((l) => l.level === 0.5)!.price).toBe(150);
  });

  it('derives the parallel channel offset from the third point', () => {
    expect(channelOffset({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 25 })).toBe(20);
  });
});

describe('simplify', () => {
  const wave = Array.from({ length: 400 }, (_, i) => ({
    x: i * 3,
    y: 100 + 60 * Math.sin(i / 25),
  }));

  it('drops samples that do not change the shape and keeps the ends', () => {
    const kept = simplify(wave, 0.5);
    expect(kept.length).toBeLessThan(80);
    expect(kept[0]).toBe(0);
    expect(kept.at(-1)).toBe(399);
    // Every dropped sample stays within the tolerance of the stored line.
    for (let k = 1; k < kept.length; k++)
      for (let i = kept[k - 1]!; i <= kept[k]!; i++)
        expect(distToSegment(wave[i]!, wave[kept[k - 1]!]!, wave[kept[k]!]!)).toBeLessThanOrEqual(
          0.5,
        );
  });

  it('keeps corners and short lines as they are', () => {
    expect(
      simplify(
        [
          { x: 0, y: 0 },
          { x: 50, y: 50 },
          { x: 100, y: 0 },
        ],
        0.5,
      ),
    ).toEqual([0, 1, 2]);
    expect(
      simplify(
        [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
        ],
        0.5,
      ),
    ).toEqual([0, 1]);
  });
});
