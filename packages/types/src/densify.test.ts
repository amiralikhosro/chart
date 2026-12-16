import { describe, expect, it } from 'vitest';
import { densifyBars, flatBar, flatBars, type Bar } from './index';

const bar = (time: number, close: number, volume = 5): Bar => ({
  time,
  open: close - 1,
  high: close + 1,
  low: close - 2,
  close,
  volume,
});

describe('densifyBars', () => {
  it('fills quiet seconds flat at the previous close with zero volume', () => {
    const out = densifyBars([bar(100, 10), bar(104, 12)], { from: 100, to: 106 });
    expect(out.map((b) => b.time)).toEqual([100, 101, 102, 103, 104, 105]);
    expect(out[0]).toEqual(bar(100, 10)); // real bars untouched
    expect(out[1]).toEqual(flatBar(101, 10));
    expect(out[3]).toEqual({ time: 103, open: 10, high: 10, low: 10, close: 10, volume: 0 });
    expect(out[4]).toEqual(bar(104, 12));
    expect(out[5]).toEqual(flatBar(105, 12)); // trailing quiet seconds up to `to`
  });

  it('carries the seed close across the leading gap', () => {
    const out = densifyBars([bar(103, 20)], { from: 100, to: 104, seedClose: 18 });
    expect(out.map((b) => [b.time, b.close, b.volume])).toEqual([
      [100, 18, 0],
      [101, 18, 0],
      [102, 18, 0],
      [103, 20, 5],
    ]);
  });

  it('starts at the first real bar when there is no seed', () => {
    const out = densifyBars([bar(102, 7)], { from: 100, to: 104 });
    expect(out.map((b) => b.time)).toEqual([102, 103]);
  });

  it('fills an entirely quiet window from the seed, and is empty without one', () => {
    expect(densifyBars([], { from: 10, to: 13, seedClose: 4 })).toEqual(flatBars(4, 10, 13));
    expect(densifyBars([], { from: 10, to: 13 })).toEqual([]);
  });

  it('is continuous: one bar per second, strictly ascending, window-bounded', () => {
    const sparse = [bar(5, 1), bar(40, 2), bar(41, 3), bar(499, 4)];
    const out = densifyBars(sparse, { from: 0, to: 500, seedClose: 0 });
    expect(out).toHaveLength(500);
    out.forEach((b, i) => expect(b.time).toBe(i));
  });

  it('keeps the first of duplicate seconds', () => {
    const out = densifyBars([bar(1, 5), bar(1, 9)], { from: 1, to: 3 });
    expect(out.map((b) => b.close)).toEqual([5, 5]);
  });

  it('fills quiet minutes when step is 60', () => {
    const out = densifyBars([bar(600, 10), bar(780, 12)], {
      from: 600,
      to: 900,
      step: 60,
    });
    expect(out.map((b) => b.time)).toEqual([600, 660, 720, 780, 840]);
    expect(out[1]).toEqual(flatBar(660, 10));
    expect(out[2]).toEqual(flatBar(720, 10));
    expect(out[3]).toEqual(bar(780, 12));
    expect(out[4]).toEqual(flatBar(840, 12));
  });

  it('flatBars respects step', () => {
    expect(flatBars(9, 100, 280, 60).map((b) => b.time)).toEqual([100, 160, 220]);
  });
});
