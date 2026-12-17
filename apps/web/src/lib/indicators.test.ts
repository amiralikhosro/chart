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
  wholeSessions,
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
      // Drawing-only indicators (sessions) draw boxes instead of plotting lines.
      if (spec.drawings) continue;
      expect(spec.lines.length, def.id).toBeGreaterThan(0);
      for (const l of spec.lines) expect(l.values.length, `${def.id}.${l.id}`).toBe(bars.length);
      // Warm-up is NaN, the tail is defined.
      for (const l of spec.lines)
        expect(Number.isFinite(l.values[bars.length - 1]), `${def.id}.${l.id}`).toBe(true);
    }
  });

  it('market sessions: one box per session per day at local market hours', () => {
    // Two UTC days of hourly bars in January (London = UTC, New York = UTC-5).
    const t0 = Date.UTC(2026, 0, 12) / 1000;
    const hourly: Bar[] = Array.from({ length: 48 }, (_, i) => ({
      time: t0 + i * 3600,
      open: 100 + i,
      high: 101 + i,
      low: 99 + i,
      close: 100.5 + i,
      volume: 1,
    }));
    const def = INDICATORS.find((d) => d.id === 'sessions')!;
    const only = { sydney: 0, tokyo: 0, london: 1, newyork: 0 };
    const spec = def.compute(wasm, toColumns(hourly), palette, 2, {
      ...resolveParams(def),
      ...only,
    });
    const boxes = spec.drawings!.boxes;
    expect(boxes).toHaveLength(2);
    // 08:00-16:30 London → bars 08:00..16:00 UTC: high of the 16:00 bar, low of the 08:00 bar.
    expect(boxes[0]).toMatchObject({
      t1: t0 + 8 * 3600,
      t2: t0 + 16 * 3600,
      top: 117,
      bottom: 107,
    });
    expect(spec.drawings!.labels[0]).toMatchObject({ text: 'London', p: 117 });
    // New York 09:30-16:00 EST = 14:30-21:00 UTC: hourly bars opening 15:00..20:00.
    const ny = def.compute(wasm, toColumns(hourly), palette, 2, {
      ...resolveParams(def),
      ...only,
      london: 0,
      newyork: 1,
      mode: 1,
    });
    expect(ny.drawings!.boxes[0]).toMatchObject({
      t1: t0 + 15 * 3600,
      t2: t0 + 20 * 3600,
      span: 'pane',
    });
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

describe('session averages on a partly loaded day', () => {
  const day = 86_400;
  const time = Float64Array.from({ length: 3 * 24 }, (_, i) => 20_000 * day + i * 3600);

  it('are not drawn until the first whole session', () => {
    const from = 7; // history starts at 07:00
    const out = wholeSessions(
      time.slice(from),
      Float64Array.from({ length: 72 - from }, () => 1),
    );
    expect(out.slice(0, 24 - from).every(Number.isNaN)).toBe(true);
    expect(out.slice(24 - from).every((v) => v === 1)).toBe(true);
  });

  it('are drawn from the start when the history starts at midnight', () => {
    expect(wholeSessions(time, new Float64Array(72)).some(Number.isNaN)).toBe(false);
  });
});
