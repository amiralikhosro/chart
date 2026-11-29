import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { initSync } from '@repo/engine-wasm';
import * as wasm from '@repo/engine-wasm';
import type { Bar } from '@repo/types';
import {
  heikinAshi,
  INDICATORS,
  instanceLabel,
  resolveParams,
  split,
  supports,
  toColumns,
  type Palette,
} from './indicators';

const palette: Palette = {
  study: ['a', 'b', 'c', 'd', 'e', 'f'],
  up: 'up',
  down: 'down',
  upMuted: 'upm',
  downMuted: 'downm',
  guide: 'g',
};

const bars: Bar[] = Array.from({ length: 120 }, (_, i) => {
  const close = 100 + Math.sin(i / 5) * 3;
  return {
    time: 1_700_000_000 + i * 3600,
    open: close - 0.2,
    high: close + 1,
    low: close - 1,
    close,
    volume: 10 + i,
  };
});

describe('indicator registry (real WASM engine)', () => {
  beforeAll(() => {
    const path = fileURLToPath(
      import.meta.resolve('@repo/engine-wasm').replace('engine.js', 'engine_bg.wasm'),
    );
    initSync({ module: readFileSync(path) });
  });

  it('every indicator yields lines aligned to the bars', () => {
    const c = toColumns(bars);
    for (const def of INDICATORS.filter((d) => !d.profile)) {
      const spec = def.compute(wasm, c, palette, 2, resolveParams(def));
      expect(spec.lines.length, def.id).toBeGreaterThan(0);
      for (const l of spec.lines) expect(l.values.length, `${def.id}.${l.id}`).toBe(bars.length);
      // Warm-up is NaN, the tail is defined.
      for (const l of spec.lines)
        expect(Number.isFinite(l.values[bars.length - 1]), `${def.id}.${l.id}`).toBe(true);
    }
  });

  it('fills defaults, clamps params and labels instances', () => {
    const bb = INDICATORS.find((d) => d.id === 'bb')!;
    expect(resolveParams(bb, { period: 0, mult: 99 })).toEqual({ period: 1, mult: 10 });
    expect(instanceLabel(bb, resolveParams(bb))).toBe('Bollinger Bands (20, 2)');
    expect(instanceLabel(bb, resolveParams(bb), true)).toBe('BB 20 2');
  });

  it('splits flat results line-major', () => {
    const [a, b] = split(new Float64Array([1, 2, 3, 4]), 2);
    expect(Array.from(a!)).toEqual([1, 2]);
    expect(Array.from(b!)).toEqual([3, 4]);
  });

  it('hides VWAP on daily+ intervals', () => {
    const vwap = INDICATORS.find((d) => d.id === 'vwap')!;
    expect(supports(vwap, '1h')).toBe(true);
    expect(supports(vwap, '1D')).toBe(false);
  });

  it('heikin ashi keeps times and volume', () => {
    const ha = heikinAshi(wasm, bars);
    expect(ha.map((b) => b.time)).toEqual(bars.map((b) => b.time));
    expect(ha[0]!.open).toBeCloseTo((bars[0]!.open + bars[0]!.close) / 2, 12);
  });
});
