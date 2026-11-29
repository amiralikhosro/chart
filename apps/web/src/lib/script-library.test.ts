import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as wasm from '@repo/engine-wasm';
import { initSync } from '@repo/engine-wasm';
import type { Bar } from '@repo/types';
import { toColumns, type Palette } from './indicators';
import { SCRIPT_LIBRARY, NEW_SCRIPT } from './script-library';
import { compileScript, rgba, runScript } from './scripts';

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
  ])('%s compiles without warnings and plots values', (_name, source) => {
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
