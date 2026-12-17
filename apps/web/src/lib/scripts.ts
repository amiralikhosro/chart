import { TimeMap, type ScriptDrawings, type StudyLine, type StudySpec } from '@repo/chart-core';
import type { Engine } from './engine';
import { autoPrecision } from './format';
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

/** A CSS rgb()/rgba()/hex color with its alpha replaced (other formats are returned as-is). */
export function withAlphaCss(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  const m = /^rgba?\(([^,]+),([^,]+),([^,)]+)/.exec(color);
  return m ? `rgba(${m[1]!.trim()}, ${m[2]!.trim()}, ${m[3]!.trim()}, ${alpha})` : color;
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

/** Drawings as the engine returns them: x in bar indices, colors packed RGBA or null. */
interface RawDrawings {
  lines: {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    color: number | null;
    width: number;
    style: 'solid' | 'dashed' | 'dotted';
    extend: 'none' | 'right' | 'both';
  }[];
  labels: {
    x: number;
    y: number;
    text: string;
    color: number | null;
    position: 'above' | 'below' | 'center';
  }[];
  boxes: { x1: number; top: number; x2: number; bottom: number; color: number | null }[];
}

/**
 * Bar indices → times (between bars interpolated, past the last bar extrapolated by the
 * usual bar step), default colors filled in. Objects whose x can't be placed are dropped.
 */
export function mapDrawings(
  raw: RawDrawings,
  times: ArrayLike<number>,
  colors: { line: string; label: string; box: string },
): ScriptDrawings | undefined {
  if (!raw.lines.length && !raw.labels.length && !raw.boxes.length) return undefined;
  const map = new TimeMap(Array.from(times));
  const t = (x: number) => map.logicalToTimeExact(x);
  const col = (c: number | null, fallback: string) => (c === null ? fallback : rgba(c));
  const out: ScriptDrawings = { lines: [], labels: [], boxes: [] };
  for (const l of raw.lines) {
    const t1 = t(l.x1);
    const t2 = t(l.x2);
    if (t1 === null || t2 === null) continue;
    out.lines.push({
      t1,
      p1: l.y1,
      t2,
      p2: l.y2,
      color: col(l.color, colors.line),
      width: l.width,
      style: l.style,
      extend: l.extend,
    });
  }
  for (const l of raw.labels) {
    const time = t(l.x);
    if (time === null) continue;
    out.labels.push({
      t: time,
      p: l.y,
      text: l.text,
      color: col(l.color, colors.label),
      position: l.position,
    });
  }
  for (const b of raw.boxes) {
    const t1 = t(b.x1);
    const t2 = t(b.x2);
    if (t1 === null || t2 === null) continue;
    out.boxes.push({ t1, top: b.top, t2, bottom: b.bottom, color: col(b.color, colors.box) });
  }
  return out;
}

/** Decimals for a script's own pane: enough for its newest values (an ATR of 0.00001 isn't 0). */
export function valuePrecision(lines: readonly Pick<StudyLine, 'values'>[]): number {
  let size = 0;
  for (const { values } of lines)
    for (let i = values.length - 1, seen = 0; i >= 0 && seen < 100; i--)
      if (Number.isFinite(values[i])) {
        size = Math.max(size, Math.abs(values[i]!));
        seen++;
      }
  return autoPrecision(size);
}

/**
 * A live bar only sends a study's newest values to the chart. `last_bar_index` moves with every
 * bar and may change any earlier value, so such scripts are drawn anew when one is added.
 */
export function scriptRevision(
  source: string,
  params: Record<string, number>,
  bars: number,
): string {
  const n = source.includes('last_bar_index') ? `|${bars}` : '';
  return `${JSON.stringify(params)}|${source}${n}`;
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
        kind: p.style,
        color: base,
        values,
        lineWidth: Math.min(4, Math.max(1, Math.round(p.width))) as StudyLine['lineWidth'],
      };
      if (perBar.length)
        line.colors = Array.from(perBar, (c) => (Number.isNaN(c) ? base : rgba(c)));
      return line;
    });
    const hlines = JSON.parse(run.hlines()) as ScriptMeta['hlines'];
    const study0 = palette.study[0]!;
    const drawings = mapDrawings(JSON.parse(run.drawings()) as RawDrawings, cols.time, {
      line: study0,
      label: study0,
      box: withAlphaCss(study0, 0.15),
    });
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
        precision: meta.overlay ? precision : valuePrecision(lines),
        lines,
        ...(drawings ? { drawings } : {}),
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
