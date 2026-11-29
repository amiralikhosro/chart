import { describe, expect, it, vi } from 'vitest';
import type { Bar } from '@repo/types';
import { BrickView, niceSize } from './bricks';

const bar = (time: number, close: number): Bar => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: 1,
});

/** Toy transform: one brick per whole-number level crossed by the closes (like Renko, box 1). */
const toy = (src: readonly Bar[]): Bar[] => {
  const out: Bar[] = [];
  let level = Math.floor(src[0]?.close ?? 0);
  for (const b of src) {
    while (b.close >= level + 1) {
      out.push(
        bar(b.time + out.filter((x) => Math.floor(x.time / 60) === b.time / 60).length, level + 1),
      );
      level++;
    }
  }
  return out;
};

describe('BrickView', () => {
  it('appends new bricks live and leaves unchanged ones alone', () => {
    const target = { setBars: vi.fn(), updateBar: vi.fn() };
    const v = new BrickView(toy, target);
    v.setBars([bar(0, 10), bar(60, 11.5)]);
    expect(target.setBars).toHaveBeenCalledWith([bar(60, 11)]);
    v.updateBar(bar(60, 11.8)); // same brick list: nothing sent
    expect(target.updateBar).not.toHaveBeenCalled();
    v.updateBar(bar(120, 13.2)); // two new bricks
    expect(target.updateBar.mock.calls.map((c) => c[0].close)).toEqual([12, 13]);
    expect(v.bricks).toHaveLength(3);
  });

  it('replaces everything when older history changes earlier bricks', () => {
    const target = { setBars: vi.fn(), updateBar: vi.fn() };
    const v = new BrickView(toy, target);
    v.setBars([bar(120, 11.5)]);
    v.prependBars([bar(0, 9), bar(60, 9.2)]);
    expect(target.setBars).toHaveBeenLastCalledWith([bar(120, 10), bar(121, 11)]);
  });
});

describe('niceSize', () => {
  it('rounds to two significant digits', () => {
    expect(niceSize(123.456)).toBe(120);
    expect(niceSize(0.0004567)).toBeCloseTo(0.00046, 10);
    expect(niceSize(0)).toBe(1);
  });
});
