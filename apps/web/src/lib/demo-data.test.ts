import { describe, expect, it } from 'vitest';
import { demoBars } from './demo-data';

describe('demoBars', () => {
  it('is deterministic, ascending and OHLC-consistent', () => {
    const a = demoBars(200, 60);
    expect(a).toEqual(demoBars(200, 60));
    for (let i = 0; i < a.length; i++) {
      const b = a[i]!;
      expect(b.high).toBeGreaterThanOrEqual(Math.max(b.open, b.close));
      expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close));
      if (i > 0) expect(b.time - a[i - 1]!.time).toBe(60);
    }
  });
});
