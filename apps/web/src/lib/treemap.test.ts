import { describe, expect, it } from 'vitest';
import { squarify } from './treemap';

const bounds = { x: 0, y: 0, w: 600, h: 400 };

describe('squarify', () => {
  it('reproduces the paper example: areas proportional, tiles inside, no overlap', () => {
    const values = [6, 6, 4, 3, 2, 2, 1];
    const tiles = squarify(values, (v) => v, bounds);
    expect(tiles).toHaveLength(7);
    const total = 600 * 400;
    for (const t of tiles) {
      expect(t.w * t.h).toBeCloseTo((t.item / 24) * total, 6);
      expect(t.x).toBeGreaterThanOrEqual(-1e-9);
      expect(t.y).toBeGreaterThanOrEqual(-1e-9);
      expect(t.x + t.w).toBeLessThanOrEqual(600 + 1e-9);
      expect(t.y + t.h).toBeLessThanOrEqual(400 + 1e-9);
    }
    for (let i = 0; i < tiles.length; i++) {
      for (let j = i + 1; j < tiles.length; j++) {
        const a = tiles[i]!;
        const b = tiles[j]!;
        const overlapW = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapH = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        expect(overlapW <= 1e-6 || overlapH <= 1e-6).toBe(true);
      }
    }
  });

  it('keeps aspect ratios reasonable for skewed data', () => {
    const values = Array.from({ length: 200 }, (_, i) => 1000 / (i + 1) ** 1.3);
    const tiles = squarify(values, (v) => v, bounds);
    const ratios = tiles.map((t) => Math.max(t.w / t.h, t.h / t.w)).sort((a, b) => a - b);
    expect(ratios[Math.floor(ratios.length / 2)]).toBeLessThan(3);
  });

  it('drops non-positive values and handles empty input', () => {
    expect(squarify([0, -1, Number.NaN], (v) => v, bounds)).toEqual([]);
    expect(squarify([5], (v) => v, bounds)[0]).toMatchObject({ x: 0, y: 0, w: 600, h: 400 });
  });
});
