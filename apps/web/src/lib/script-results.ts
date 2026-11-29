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
export const useScriptResults = create<ScriptResults>()((set) => ({
  byUid: {},
  set: (uid, state) => set((s) => ({ byUid: { ...s.byUid, [uid]: state } })),
  drop: (uid) =>
    set((s) => {
      if (!(uid in s.byUid)) return s;
      const byUid = { ...s.byUid };
      delete byUid[uid];
      return { byUid };
    }),
}));
