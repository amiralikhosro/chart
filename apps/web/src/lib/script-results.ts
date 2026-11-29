import { create } from 'zustand';
import type { Backtest, Diagnostic, ScriptMeta } from './scripts';

export interface ScriptRunState {
  meta: ScriptMeta | null;
  /** First compile error, when the script doesn't compile. */
  error: Diagnostic | null;
  backtest: Backtest | null;
  /** Bar times the backtest ran over (for trade markers / equity chart). */
  times: Float64Array | null;
}

interface ScriptResults {
  byUid: Record<string, ScriptRunState>;
  set: (uid: string, state: ScriptRunState) => void;
  drop: (uid: string) => void;
}

/** Latest outcome of every script study (fed by useStudies, read by chips and the tester). */
/** Compiled meta and diagnostics are cached per source, so identity means "unchanged". */
function sameRun(a: ScriptRunState | undefined, b: ScriptRunState): boolean {
  return (
    !!a &&
    a.meta === b.meta &&
    a.error === b.error &&
    a.backtest === null &&
    b.backtest === null &&
    a.times === null &&
    b.times === null
  );
}

export const useScriptResults = create<ScriptResults>()((set) => ({
  byUid: {},
  // Indicators re-run on every tick with the same outcome: keep the old object then, so
  // chips and the tester don't re-render per tick (strategies change and do update).
  set: (uid, state) =>
    set((s) => (sameRun(s.byUid[uid], state) ? s : { byUid: { ...s.byUid, [uid]: state } })),
  drop: (uid) =>
    set((s) => {
      if (!(uid in s.byUid)) return s;
      const byUid = { ...s.byUid };
      delete byUid[uid];
      return { byUid };
    }),
}));
