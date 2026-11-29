'use client';

import { useEffect, useRef } from 'react';
import type { ChartCore } from '@repo/chart-core';
import type { Bar, Interval } from '@repo/types';
import type { Engine } from './engine';
import { INDICATOR_BY_ID, supports, toColumns, type Palette } from './indicators';

/**
 * Keeps chart studies in sync with the bars. Recomputes every active indicator in WASM
 * at most once per animation frame (O(n) per tick — fine for thousands of bars; an
 * incremental engine API is the follow-up).
 */
export function useStudies(opts: {
  chart: ChartCore | null;
  engine: Engine | null;
  studies: string[];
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
    const active = studies
      .map((id) => INDICATOR_BY_ID.get(id))
      .filter((d) => d !== undefined && supports(d, interval));
    for (const id of shown.current) {
      if (!active.some((d) => d!.id === id)) {
        chart.removeStudy(id);
        shown.current.delete(id);
      }
    }
    const bars = barsRef.current;
    if (bars.length === 0) return;
    const cols = toColumns(bars);
    for (const def of active) {
      chart.setStudy({
        id: def!.id,
        pane: def!.pane,
        ...def!.compute(engine, cols, palette, precision),
      });
      shown.current.add(def!.id);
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
