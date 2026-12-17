import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as wasm from '@repo/engine-wasm';
import { initSync } from '@repo/engine-wasm';
import { toColumns, type Palette } from './indicators';
import { runScript, scriptRevision, valuePrecision } from './scripts';

const palette: Palette = {
  study: ['#111111'],
  up: 'up',
  down: 'down',
  upMuted: 'upm',
  downMuted: 'downm',
  guide: 'g',
};
const cols = toColumns(
  Array.from({ length: 60 }, (_, i) => {
    const close = 1e-5 * (1 + (i % 7) / 100);
    return { time: i * 60, open: close, high: close * 1.01, low: close, close, volume: 1 };
  }),
);

describe('scripts on the chart', () => {
  beforeAll(() => {
    const path = fileURLToPath(
      import.meta.resolve('@repo/engine-wasm').replace('engine.js', 'engine_bg.wasm'),
    );
    initSync({ module: readFileSync(path) });
  });

  it('draws style "area" as an area and shows enough decimals for tiny values', () => {
    const r = runScript(
      wasm,
      'indicator "x"\nplot(ta.atr(5), style: "area")',
      {},
      cols,
      palette,
      2,
    );
    if (!r.ok) throw new Error(r.diagnostics[0]!.message);
    expect(r.spec.lines[0]!.kind).toBe('area');
    expect(r.spec.precision).toBeGreaterThanOrEqual(8);
  });

  it('keeps two decimals for ordinary values', () => {
    expect(valuePrecision([{ values: [NaN, 30, 70] }])).toBe(2);
    expect(valuePrecision([{ values: [0, 0] }])).toBe(2);
  });

  it('redraws scripts that look at last_bar_index when a bar is added, and only those', () => {
    const tail = 'plot(bar_index > last_bar_index - 10 ? close : na)';
    expect(scriptRevision(tail, {}, 100)).not.toBe(scriptRevision(tail, {}, 101));
    expect(scriptRevision('plot(close)', {}, 100)).toBe(scriptRevision('plot(close)', {}, 101));
  });
});
