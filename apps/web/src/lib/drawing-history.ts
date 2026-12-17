import type { Drawing } from '@repo/chart-core';

/** Undo/redo depth per symbol. */
const DEPTH = 100;
/** Changes closer together than this merge into one step (live edits in a dialog, typing). */
const MERGE_MS = 700;

interface Stacks {
  past: Drawing[][];
  future: Drawing[][];
  lastAt: number;
  /** What the last recorded change edited (null: an add/remove, never merged). */
  lastKey: string | null;
}

/**
 * Undo/redo of the drawings on each symbol. `record(ticker, before)` is called with the list
 * as it was just before a change made by the user; `undo`/`redo` return the list to restore
 * (the caller applies it to the chart and the store, which doesn't record again).
 */
export function createDrawingHistory(now: () => number = Date.now) {
  const byTicker = new Map<string, Stacks>();
  const stacks = (t: string) => {
    let s = byTicker.get(t);
    if (!s) byTicker.set(t, (s = { past: [], future: [], lastAt: 0, lastKey: null }));
    return s;
  };
  return {
    record(ticker: string, before: readonly Drawing[], after: readonly Drawing[]): void {
      const s = stacks(ticker);
      const t = now();
      // A quick burst of edits to the same drawing(s) (live settings, typing) keeps its
      // first "before" only, so one undo reverts the whole edit. Adding or removing a
      // drawing, or editing another one, is always its own step.
      const key = editKey(before, after);
      const burst = t - s.lastAt < MERGE_MS && key !== null && key === s.lastKey;
      if (!burst || s.past.length === 0) {
        s.past.push(structuredClone([...before]));
        if (s.past.length > DEPTH) s.past.shift();
      }
      s.lastAt = t;
      s.lastKey = key;
      s.future = [];
    },
    undo(ticker: string, current: readonly Drawing[]): Drawing[] | null {
      const s = stacks(ticker);
      const prev = s.past.pop();
      if (!prev) return null;
      s.future.push(structuredClone([...current]));
      s.lastAt = 0;
      s.lastKey = null;
      return prev;
    },
    redo(ticker: string, current: readonly Drawing[]): Drawing[] | null {
      const s = stacks(ticker);
      const next = s.future.pop();
      if (!next) return null;
      s.past.push(structuredClone([...current]));
      s.lastAt = 0;
      s.lastKey = null;
      return next;
    },
    /** Forgets the steps of one symbol, or of all. */
    clear(ticker?: string): void {
      if (ticker === undefined) byTicker.clear();
      else byTicker.delete(ticker);
    },
    canUndo: (ticker: string) => (byTicker.get(ticker)?.past.length ?? 0) > 0,
    canRedo: (ticker: string) => (byTicker.get(ticker)?.future.length ?? 0) > 0,
  };
}

/** Ids of the drawings an edit changed; null when drawings were added or removed. */
function editKey(before: readonly Drawing[], after: readonly Drawing[]): string | null {
  if (before.length !== after.length) return null;
  const old = new Map(before.map((d) => [d.id, JSON.stringify(d)]));
  const changed: string[] = [];
  for (const d of after) {
    const prev = old.get(d.id);
    if (prev === undefined) return null;
    if (prev !== JSON.stringify(d)) changed.push(d.id);
  }
  return changed.join(',');
}

/** The workspace's history (one per page). */
export const drawingHistory = createDrawingHistory();
