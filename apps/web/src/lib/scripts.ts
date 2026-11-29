import type { StudyLine, StudySpec } from '@repo/chart-core';
import type { Engine } from './engine';
import type { Columns, Palette } from './indicators';

export interface ScriptInput {
  title: string;
  kind: 'int' | 'float' | 'bool';
  default: number;
  min: number | null;
  max: number | null;
  step: number | null;
}

export interface ScriptMeta {
  kind: 'indicator' | 'strategy';
  name: string;
  overlay: boolean;
  inputs: ScriptInput[];
  plots: {
    title: string;
    style: 'line' | 'histogram' | 'area';
    width: number;
    color: number | null;
  }[];
  hlines: { price: number; title: string; color: number | null }[];
  strategy: { initialCapital: number; qtyPercent: number; commissionPercent: number } | null;
}

export interface Diagnostic {
  severity: 'error' | 'warning';
  message: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
}

export interface Trade {
  id: string;
  direction: 'long' | 'short';
  entryTime: number;
  entryPrice: number;
  exitTime: number | null;
  exitPrice: number | null;
  qty: number;
  pnl: number;
  pnlPercent: number;
}

export interface Backtest {
  trades: Trade[];
  metrics: {
    netProfit: number;
    netProfitPercent: number;
    closedTrades: number;
    winRate: number | null;
    profitFactor: number | null;
    maxDrawdown: number;
    maxDrawdownPercent: number;
    avgTrade: number | null;
    buyAndHoldPercent: number;
  };
  equity: Float64Array;
}

type Compiled =
  | { ok: true; script: InstanceType<Engine['Script']>; meta: ScriptMeta; warnings: Diagnostic[] }
  | { ok: false; diagnostics: Diagnostic[] };

const MAX_CACHE = 64;
const cache = new Map<string, Compiled>();

/** Compiles once per distinct source (studies re-run every frame on live bars). */
export function compileScript(engine: Engine, source: string): Compiled {
  const hit = cache.get(source);
  if (hit) return hit;
  const checked = JSON.parse(engine.check_script(source)) as {
    ok: boolean;
    diagnostics: Diagnostic[];
    meta: ScriptMeta | null;
  };
  const result: Compiled =
    checked.ok && checked.meta
      ? {
          ok: true,
          script: new engine.Script(source),
          meta: checked.meta,
          warnings: checked.diagnostics,
        }
      : { ok: false, diagnostics: checked.diagnostics };
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value!;
    const old = cache.get(oldest);
    if (old?.ok) old.script.free();
    cache.delete(oldest);
  }
  cache.set(source, result);
  return result;
}

/** Packed RGBA (from the language) → CSS color. */
export function rgba(packed: number): string {
  const v = packed >>> 0;
  const a = (v & 0xff) / 255;
  return `rgba(${v >>> 24}, ${(v >>> 16) & 0xff}, ${(v >>> 8) & 0xff}, ${a.toFixed(3)})`;
}

/** Instance params ("0", "1", …) → input values in declaration order. */
export function inputValues(meta: ScriptMeta, params: Record<string, number>): Float64Array {
  return Float64Array.from(meta.inputs, (inp, i) => params[String(i)] ?? inp.default);
}

/** "RSI bands (14, 2)" */
export function scriptLabel(
  meta: ScriptMeta,
  params: Record<string, number>,
  short = false,
): string {
  const values = Array.from(inputValues(meta, params), (v, i) =>
    meta.inputs[i]!.kind === 'bool' ? (v ? 'on' : 'off') : String(v),
  );
  if (!values.length) return meta.name;
  return short ? `${meta.name} ${values.join(' ')}` : `${meta.name} (${values.join(', ')})`;
}

export type ScriptResult =
  | {
      ok: true;
      meta: ScriptMeta;
      spec: Omit<StudySpec, 'id' | 'revision'>;
      backtest: Backtest | null;
    }
  | { ok: false; diagnostics: Diagnostic[] };

/** Runs a script over the bars and maps its plots/hlines to a chart study. */
export function runScript(
  engine: Engine,
  source: string,
  params: Record<string, number>,
  cols: Columns,
  palette: Palette,
  precision: number,
): ScriptResult {
  const compiled = compileScript(engine, source);
  if (!compiled.ok) return compiled;
  const { script, meta } = compiled;
  const run = script.run(
    inputValues(meta, params),
    cols.time,
    cols.open,
    cols.high,
    cols.low,
    cols.close,
    cols.volume,
  );
  try {
    const lines: StudyLine[] = meta.plots.map((p, i) => {
      const values = run.plot_values(i);
      const perBar = run.plot_colors(i);
      const base = p.color !== null ? rgba(p.color) : palette.study[i % palette.study.length]!;
      const line: StudyLine = {
        id: `p${i}`,
        kind: p.style === 'histogram' ? 'histogram' : 'line',
        color: base,
        values,
        lineWidth: Math.min(4, Math.max(1, Math.round(p.width))) as StudyLine['lineWidth'],
      };
      if (perBar.length)
        line.colors = Array.from(perBar, (c) => (Number.isNaN(c) ? base : rgba(c)));
      return line;
    });
    const hlines = JSON.parse(run.hlines()) as ScriptMeta['hlines'];
    const bt = run.backtest();
    const backtest: Backtest | null = bt
      ? { ...(JSON.parse(bt) as Omit<Backtest, 'equity'>), equity: run.equity() }
      : null;
    return {
      ok: true,
      meta,
      backtest,
      spec: {
        pane: meta.overlay ? 'overlay' : 'separate',
        precision: meta.overlay ? precision : 2,
        lines,
        levels: hlines.map((h) => ({
          price: h.price,
          color: h.color !== null ? rgba(h.color) : palette.guide,
        })),
      },
    };
  } finally {
    run.free();
  }
}
