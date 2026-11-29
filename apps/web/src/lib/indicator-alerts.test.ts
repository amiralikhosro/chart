import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as wasm from '@repo/engine-wasm';
import { ALERT_TEMPLATES, defaults } from './indicator-alerts';

describe('indicator alert templates (real WASM compiler)', () => {
  beforeAll(() => {
    const path = fileURLToPath(
      import.meta.resolve('@repo/engine-wasm').replace('engine.js', 'engine_bg.wasm'),
    );
    wasm.initSync({ module: readFileSync(path) });
  });

  const cases = ALERT_TEMPLATES.flatMap((t) => t.variants.map((v) => [t, v.id] as const));
  it.each(cases)('%s / %s compiles to one alert condition without warnings', (t, variant) => {
    const r = JSON.parse(wasm.check_script(t.source(defaults(t), variant)));
    expect(r.diagnostics).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.meta.alerts).toHaveLength(1);
    expect(t.describe(defaults(t), variant)).not.toMatch(/undefined/);
  });
});
