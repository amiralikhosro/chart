import { describe, expect, it } from 'vitest';
import { FRVP_DEFAULTS, fixedRangeVolumeProfile, hasVolume, profileRows } from './frvp';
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

  /** Draws the tool with a profile (or none) and returns what it painted. */
  function paint(options: Record<string, unknown>, profile: typeof prof | null) {
    const texts: string[] = [];
    const fills: { x: number; w: number; color: string }[] = [];
    const strokes: string[] = [];
    let fillStyle = '';
    const ctx = new Proxy(
      {},
      {
        get: (_t, k) =>
          k === 'measureText'
            ? () => ({ width: 30 })
            : k === 'fillText'
              ? (t: string) => texts.push(t)
              : k === 'fillRect'
                ? (x: number, _y: number, w: number) => fills.push({ x, w, color: fillStyle })
                : () => undefined,
        set: (_t, k, v) => {
          if (k === 'fillStyle') fillStyle = String(v);
          if (k === 'strokeStyle') strokes.push(String(v));
          return true;
        },
      },
    ) as CanvasRenderingContext2D;
    fixedRangeVolumeProfile.draw({
      ctx,
      pts: [
        { x: 100, y: 50 },
        { x: 300, y: 80 },
      ],
      data: [
        { time: 1000, price: 1 },
        { time: 2000, price: 1 },
      ],
      rect: { left: 0, top: 0, right: 500, bottom: 1000 },
      style: { color: '#2f8cf0', width: 1, dash: 'solid' },
      drawing: { options },
      formatPrice: (v: number) => v.toFixed(0),
      barsBetween: () => 0,
      priceToY,
      colors: { up: '#0f0', down: '#f00', text: '#fff', labelBg: '#000' },
      profile: () => profile,
    } as unknown as DrawContext);
    return { texts, fills, strokes };
  }

  it('says so when the range has no profile or no volume', () => {
    expect(paint({}, null).texts).toEqual(['No volume data in range']);
    const flat = { ...prof, rows: Float64Array.from([0, 0, 0, 0, 0]) };
    expect(paint({}, flat).texts).toEqual(['No volume data in range']);
    expect(hasVolume(prof)).toBe(true);
  });

  it('POC and the value area lines can each be hidden, and labels drop prices', () => {
    const t = paint({ showPoc: false }, prof).texts;
    expect(t).toEqual(expect.arrayContaining(['VAH 106', 'VAL 102']));
    expect(t.some((x) => x.startsWith('POC'))).toBe(false);
    const u = paint({ showValueArea: false }, prof).texts;
    expect(u).toEqual(['POC 103']);
    expect(paint({ showPrices: false }, prof).texts).toEqual(
      expect.arrayContaining(['POC', 'VAH', 'VAL']),
    );
  });

  it('the profile grows from the chosen side, in the chosen color', () => {
    const left = paint({ profileWidth: 50 }, prof).fills.filter((f) => f.w > 0 && f.x === 100);
    expect(left.length).toBeGreaterThan(0);
    const right = paint({ profileSide: 'right', profileWidth: 50, fillColor: '#00ff00' }, prof);
    const bars = right.fills.filter((f) => f.color.startsWith('rgba(0, 255, 0'));
    expect(bars.length).toBeGreaterThan(0);
    // 200px range × 50% = 100px for the longest row, ending at the right edge (300).
    expect(bars.some((f) => f.x === 200 && f.w === 100)).toBe(true);
  });

  it('the POC line color is configurable', () => {
    expect(paint({ pocColor: '#123456' }, prof).strokes).toContain('#123456');
    expect(paint({}, prof).strokes).toContain(FRVP_DEFAULTS.pocColor);
  });
});
