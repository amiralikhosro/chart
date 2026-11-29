'use client';

import { useEffect, useRef } from 'react';
import type { ChartCore } from '@repo/chart-core';
import type { Bar, Interval } from '@repo/types';
import type { Engine } from './engine';
import { INDICATOR_BY_ID, resolveParams, supports, toColumns, type Palette } from './indicators';
import type { StudyInstance } from './store';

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
  const latest = useRef(opts);
  latest.current = opts;

  const recompute = () => {
    frame.current = null;
    const { chart, engine, studies, interval, palette, precision } = latest.current;
    if (!chart || !engine || !palette) return;
    const active = studies.flatMap((inst) => {
      const def = INDICATOR_BY_ID.get(inst.type);
      return def && !def.profile && supports(def, interval) ? [{ inst, def }] : [];
    });
    // Keyed by instance uid: two SMAs are two studies.
    for (const uid of shown.current) {
      if (!active.some((a) => a.inst.uid === uid)) {
        chart.removeStudy(uid);
        shown.current.delete(uid);
      }
    }
    const bars = barsRef.current;
    if (bars.length === 0) return;
    const cols = toColumns(bars);
    const seen = new Map<string, number>();
    for (const { inst, def } of active) {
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
    },
    [],
  );
  // A new chart starts without studies.
  useEffect(() => {
    shown.current.clear();
  }, [opts.chart]);

  return {
    /** Call with the full, current bar array whenever it changes. */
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
