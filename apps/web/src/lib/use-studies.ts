'use client';

import { useEffect, useRef } from 'react';
import type { ChartCore, MarkerSpec } from '@repo/chart-core';
import type { Bar, Interval } from '@repo/types';
import type { Engine } from './engine';
import {
  INDICATOR_BY_ID,
  resolveParams,
  supports,
  toColumns,
  type IndicatorDef,
  type Palette,
} from './indicators';
import type { StudyInstance } from './store';
import { runScript, scriptRevision, type Backtest } from './scripts';
import { useScriptResults } from './script-results';

/**
 * Keeps chart studies in sync with the bars. Recomputes every active indicator in WASM
 * at most once per animation frame (O(n) per tick — fine for thousands of bars; an
 * incremental engine API is the follow-up).
 */
export function useStudies(opts: {
  chart: ChartCore | null;
  engine: Engine | null;
  studies: StudyInstance[];
  interval: Interval;
  palette: Palette | null;
  precision: number;
}) {
  const barsRef = useRef<readonly Bar[]>([]);
  const frame = useRef<number | null>(null);
  const shown = useRef(new Set<string>());
  /** Script study uids of this chart (their results are dropped on unmount). */
  const scriptUids = useRef<string[]>([]);
  /** Strategy trade markers per study, merged onto the price series. */
  const markers = useRef(new Map<string, MarkerSpec[]>());
  const latest = useRef(opts);
  latest.current = opts;

  /** Duration of the last run (ms). */
  const cost = useRef(0);

  const recompute = () => {
    const started = performance.now();
    compute();
    cost.current = performance.now() - started;
  };

  const compute = () => {
    frame.current = null;
    const { chart, engine, studies, interval, palette, precision } = latest.current;
    if (!chart || !engine || !palette) return;
    // `all` includes hidden studies: they stay in the legend (and keep their script results)
    // but are not on the chart.
    const all = studies.flatMap((inst): { inst: StudyInstance; def: IndicatorDef | null }[] => {
      if (inst.type === 'script') return inst.source ? [{ inst, def: null }] : [];
      const def = INDICATOR_BY_ID.get(inst.type);
      return def && !def.profile && supports(def, interval) ? [{ inst, def }] : [];
    });
    const active = all.filter((a) => !a.inst.hidden);
    // Keyed by instance uid: two SMAs are two studies.
    for (const uid of shown.current) {
      if (!active.some((a) => a.inst.uid === uid)) {
        chart.removeStudy(uid);
        shown.current.delete(uid);
        if (!all.some((a) => a.inst.uid === uid)) useScriptResults.getState().drop(uid);
      }
    }
    for (const uid of markers.current.keys()) {
      if (!active.some((a) => a.inst.uid === uid)) markers.current.delete(uid);
    }
    const bars = barsRef.current;
    if (bars.length === 0) return;
    const cols = toColumns(bars);
    const seen = new Map<string, number>();
    scriptUids.current = all.filter((a) => !a.def).map((a) => a.inst.uid);
    // Hidden scripts still run so their chip keeps its label and any error.
    for (const { inst } of all) {
      if (!inst.hidden || inst.type !== 'script') continue;
      const res = runScript(engine, inst.source!, inst.params, cols, palette, precision);
      useScriptResults.getState().set(
        inst.uid,
        res.ok
          ? {
              meta: res.meta,
              error: null,
              backtest: res.backtest,
              times: res.backtest ? cols.time : null,
            }
          : {
              meta: null,
              error: res.diagnostics.find((d) => d.severity === 'error') ?? null,
              backtest: null,
              times: null,
            },
      );
    }
    for (const { inst, def } of active) {
      if (!def) {
        // ChartScript instance: compile (cached) + run; errors surface on its chip.
        const res = runScript(engine, inst.source!, inst.params, cols, palette, precision);
        const results = useScriptResults.getState();
        if (!res.ok) {
          results.set(inst.uid, {
            meta: null,
            error: res.diagnostics.find((d) => d.severity === 'error') ?? null,
            backtest: null,
            times: null,
          });
          if (shown.current.delete(inst.uid)) chart.removeStudy(inst.uid);
          continue;
        }
        results.set(inst.uid, {
          meta: res.meta,
          error: null,
          backtest: res.backtest,
          times: res.backtest ? cols.time : null,
        });
        if (res.backtest) markers.current.set(inst.uid, tradeMarkers(res.backtest, palette));
        else markers.current.delete(inst.uid);
        // A script with nothing to show (no plots, no drawings yet) has no study to render.
        if (res.spec.lines.length === 0 && !res.spec.drawings) {
          if (shown.current.delete(inst.uid)) chart.removeStudy(inst.uid);
          continue;
        }
        chart.setStudy({
          id: inst.uid,
          revision: scriptRevision(inst.source!, inst.params, bars.length),
          ...res.spec,
        });
        shown.current.add(inst.uid);
        continue;
      }
      const params = resolveParams(def, inst.params);
      // The n-th instance of a type rotates the palette, so two EMAs never share a color.
      const nth = seen.get(def.id) ?? 0;
      seen.set(def.id, nth + 1);
      const p = nth === 0 ? palette : { ...palette, study: rotate(palette.study, nth) };
      chart.setStudy({
        id: inst.uid,
        pane: def.pane,
        revision: JSON.stringify(params),
        ...def.compute(engine, cols, p, precision, params),
      });
      shown.current.add(inst.uid);
    }
    chart.setMarkers([...markers.current.values()].flat());
  };

  const schedule = () => {
    frame.current ??= requestAnimationFrame(recompute);
  };

  useEffect(() => {
    schedule();
  }, [opts.chart, opts.engine, opts.studies, opts.interval, opts.palette, opts.precision]);
  useEffect(
    () => () => {
      // Reset the id too: StrictMode remounts reuse this ref, and a stale id would
      // make `??=` above believe a frame is still pending forever.
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      // The chart is going away (grid shrunk, page left): its script results must not
      // linger in the tester and chips.
      const results = useScriptResults.getState();
      for (const uid of scriptUids.current) results.drop(uid);
    },
    [],
  );
  // A new chart starts without studies.
  useEffect(() => {
    shown.current.clear();
  }, [opts.chart]);

  return {
    /** Call with the full, current bar array whenever it changes. */
    cost: () => cost.current,
    onBars(bars: readonly Bar[]) {
      barsRef.current = bars;
      schedule();
    },
  };
}

function rotate<T>(list: readonly T[], by: number): T[] {
  const k = by % list.length;
  return [...list.slice(k), ...list.slice(0, k)];
}

/** Entries as arrows (long below / short above the bar), exits as dots with the P&L. */
function tradeMarkers(bt: Backtest, palette: Palette): MarkerSpec[] {
  const out: MarkerSpec[] = [];
  for (const t of bt.trades) {
    const long = t.direction === 'long';
    out.push({
      time: t.entryTime,
      position: long ? 'belowBar' : 'aboveBar',
      shape: long ? 'arrowUp' : 'arrowDown',
      color: long ? palette.up : palette.down,
      text: t.id,
    });
    if (t.exitTime !== null) {
      out.push({
        time: t.exitTime,
        position: long ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        color: t.pnl >= 0 ? palette.up : palette.down,
        text: `${t.pnlPercent >= 0 ? '+' : ''}${t.pnlPercent.toFixed(1)}%`,
      });
    }
  }
  return out;
}
