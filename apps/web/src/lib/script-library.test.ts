import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as wasm from '@repo/engine-wasm';
import { initSync } from '@repo/engine-wasm';
import type { Bar } from '@repo/types';
import { toColumns, type Palette } from './indicators';
import { SCRIPT_LIBRARY, NEW_SCRIPT } from './script-library';
import type { ScriptDrawings } from '@repo/chart-core';
import { compileScript, mapDrawings, rgba, runScript } from './scripts';

const palette: Palette = {
  study: ['a', 'b', 'c', 'd', 'e', 'f'],
  up: 'u',
  down: 'd',
  upMuted: 'um',
  downMuted: 'dm',
  guide: 'g',
};

/** A deterministic random walk with trends, so crossovers and strategies trigger. */
function walk(n: number): Bar[] {
  let seed = 7;
  const rand = () => ((seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32), seed / 2 ** 32);
  let close = 100;
  return Array.from({ length: n }, (_, i) => {
    const open = close;
    close = Math.max(1, open * (1 + (rand() - 0.5) * 0.04 + Math.sin(i / 40) * 0.004));
    return {
      time: 1_700_000_000 + i * 3600,
      open,
      high: Math.max(open, close) * (1 + rand() * 0.01),
      low: Math.min(open, close) * (1 - rand() * 0.01),
      close,
      volume: 100 + rand() * 1000,
    };
  });
}

describe('script library (real WASM engine)', () => {
  beforeAll(() => {
    const path = fileURLToPath(
      import.meta.resolve('@repo/engine-wasm').replace('engine.js', 'engine_bg.wasm'),
    );
    initSync({ module: readFileSync(path) });
  });

  const cols = toColumns(walk(600));

  it.each([
    ...SCRIPT_LIBRARY.map((s) => [s.name, s.source] as const),
    ['new script template', NEW_SCRIPT] as const,
  ])('%s compiles without warnings and plots or draws', (_name, source) => {
    const compiled = compileScript(wasm, source);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.warnings).toEqual([]);
    const result = runScript(wasm, source, {}, cols, palette, 2);
    if (!result.ok) throw new Error('run failed');
    for (const line of result.spec.lines) {
      const finite = Array.from(line.values).filter(Number.isFinite).length;
      expect(finite, `${line.id} has values`).toBeGreaterThan(100);
    }
  });

  it('pattern scripts draw on the chart', () => {
    const expected: Record<string, (d: NonNullable<ScriptDrawings>) => boolean> = {
      pivots: (d) => d.labels.length > 10,
      zigzag: (d) => d.lines.length > 10 && d.lines.at(-1)!.style === 'dashed',
      'auto-fib': (d) => d.lines.length === 7 && d.labels.length === 7,
      'candle-patterns': (d) => d.labels.length > 5,
      'support-resistance': (d) => d.lines.length === 6 && d.lines[0]!.extend === 'right',
    };
    for (const s of SCRIPT_LIBRARY.filter((x) => x.category === 'Patterns')) {
      const result = runScript(wasm, s.source, {}, cols, palette, 2);
      if (!result.ok) throw new Error(s.name);
      const d = result.spec.drawings;
      expect(d, s.name).toBeDefined();
      expect(expected[s.id]?.(d!), s.id).toBe(true);
      // Every object lands on a real time; x past the last bar is extrapolated forward.
      for (const l of d!.lines) expect(Number.isFinite(l.t1) && Number.isFinite(l.t2)).toBe(true);
    }
  });

  it('maps bar indices to times, past the last bar too', () => {
    const times = [100, 200, 300];
    const d = mapDrawings(
      {
        lines: [
          { x1: 0.5, y1: 1, x2: 4, y2: 2, color: null, width: 1, style: 'solid', extend: 'none' },
        ],
        labels: [{ x: 1, y: 5, text: 'a', color: 0xff0000ff, position: 'above' }],
        boxes: [],
      },
      times,
      { line: 'L', label: 'T', box: 'B' },
    )!;
    expect(d.lines[0]).toMatchObject({ t1: 150, t2: 500, color: 'L' });
    expect(d.labels[0]).toMatchObject({ t: 200, color: 'rgba(255, 0, 0, 1.000)' });
    expect(
      mapDrawings({ lines: [], labels: [], boxes: [] }, times, { line: '', label: '', box: '' }),
    ).toBeUndefined();
  });

  it('strategies trade and report metrics', () => {
    for (const s of SCRIPT_LIBRARY.filter((x) => x.category === 'Strategy')) {
      const result = runScript(wasm, s.source, {}, cols, palette, 2);
      if (!result.ok || !result.backtest) throw new Error(`${s.name}: no backtest`);
      expect(result.backtest.trades.length, s.name).toBeGreaterThan(2);
      expect(result.backtest.equity.length).toBe(600);
      expect(Number.isFinite(result.backtest.metrics.netProfit)).toBe(true);
    }
  });

  it('reports diagnostics instead of throwing', () => {
    const compiled = compileScript(wasm, 'plot(ta.sma(close, len))');
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) expect(compiled.diagnostics[0]).toMatchObject({ severity: 'error', line: 1 });
  });

  it('converts packed colors', () => {
    expect(rgba(0xff0000ff)).toBe('rgba(255, 0, 0, 1.000)');
    expect(rgba(0x30a46c80)).toBe('rgba(48, 164, 108, 0.502)');
  });
});
