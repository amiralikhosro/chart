import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as wasm from '@repo/engine-wasm';

let ready = false;

/** The Rust engine (WASM), loaded synchronously on first use. */
function engine() {
  if (!ready) {
    const path = fileURLToPath(
      import.meta.resolve('@repo/engine-wasm').replace('engine.js', 'engine_bg.wasm'),
    );
    wasm.initSync({ module: readFileSync(path) });
    ready = true;
  }
  return wasm;
}

interface CheckResult {
  ok: boolean;
  diagnostics: { message: string; line: number }[];
  meta: { alerts: { message: string }[] } | null;
}

/**
 * Validates a script alert with the same compiler the alerts service runs: it must
 * compile and have the chosen `alert(…)` condition. Returns an error message or null.
 */
export function checkScriptAlert(source: string, alertIndex: number): string | null {
  const r = JSON.parse(engine().check_script(source)) as CheckResult;
  if (!r.ok || !r.meta) {
    const d = r.diagnostics[0];
    return `The script does not compile${d ? ` (line ${d.line}: ${d.message})` : ''}`;
  }
  const n = r.meta.alerts.length;
  if (n === 0) return 'The script has no alert(…) conditions';
  if (alertIndex >= n) return `The script has ${n} alert condition${n > 1 ? 's' : ''}`;
  return null;
}
