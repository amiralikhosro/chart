import { describe, expect, it } from 'vitest';
import { fixedRangeVolumeProfile, profileRows } from './frvp';
import type { DrawContext } from './draw-utils';

const prof = {
  low: 100,
  high: 110,
  rows: Float64Array.from([1, 4, 2, 1, 0]),
  poc: 1, // rows: 100-102, 102-104, 104-106, 106-108, 108-110
  valueAreaLow: 1,
  valueAreaHigh: 2,
};
const priceToY = (p: number) => 1000 - p * 10; // linear, y grows downwards

describe('fixed range volume profile', () => {
  it('lays out one row per price band, widest at the most volume, marking the value area', () => {
    const rows = profileRows(prof, priceToY, 100);
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => r.w)).toEqual([25, 100, 50, 25, 0]);
    expect(rows[0]).toMatchObject({ y: -20, h: 20 }); // 100..102 → y -20..0
    expect(rows.map((r) => r.inValueArea)).toEqual([false, true, true, false, false]);
  });

  it('asks for the profile of the drawn time range and draws POC/VAH/VAL', () => {
    const asked: [number, number][] = [];
    const texts: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get: (_t, k) =>
          k === 'measureText'
            ? () => ({ width: 30 })
            : k === 'fillText'
              ? (t: string) => texts.push(t)
              : () => undefined,
        set: () => true,
      },
    ) as CanvasRenderingContext2D;
    fixedRangeVolumeProfile.draw({
      ctx,
      pts: [
        { x: 300, y: 50 },
        { x: 100, y: 80 },
      ],
      data: [
        { time: 2000, price: 1 },
        { time: 1000, price: 1 },
      ],
      rect: { left: 0, top: 0, right: 500, bottom: 1000 },
      style: { color: '#2f8cf0', width: 1, dash: 'solid' },
      drawing: {},
      formatPrice: (v: number) => v.toFixed(0),
      barsBetween: () => 0,
      priceToY,
      colors: { up: '#0f0', down: '#f00', text: '#fff', labelBg: '#000' },
      profile: (from: number, to: number) => {
        asked.push([from, to]);
        return prof;
      },
    } as DrawContext);
    expect(asked).toEqual([[1000, 2000]]);
    // POC mid-row 1 (102-104), value area rows 1-2 → 102..106.
    expect(texts).toEqual(expect.arrayContaining(['POC 103', 'VAH 106', 'VAL 102']));
  });
});
