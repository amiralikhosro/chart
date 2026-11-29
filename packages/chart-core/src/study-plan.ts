/** What a study's series last rendered. */
export interface StudySnapshot {
  /** Bumped by the chart on every setBars/prependBars: any history replacement. */
  generation: number;
  length: number;
  firstTime: number | undefined;
  /** StudySpec.revision: parameter changes recompute every value. */
  revision?: string | undefined;
}

export type StudyUpdate =
  /** setData everything. */
  | 'full'
  /** Only the last bar changed: patch the last point. */
  | 'tail'
  /** One bar appended: patch the previous point (its final value) and append the new one. */
  | 'append';

/**
 * Decides the cheapest correct update. Anything other than a live tick on the same
 * history — a new ticker on an identical time grid, prepended history, new parameters
 * (revision), a palette change (per-point colors are baked into the data) — must re-send
 * everything.
 */
export function planStudyUpdate(
  prev: StudySnapshot | null,
  next: StudySnapshot,
  colorsChanged: boolean,
): StudyUpdate {
  if (!prev || colorsChanged || prev.length === 0) return 'full';
  if (prev.generation !== next.generation || prev.firstTime !== next.firstTime) return 'full';
  if (prev.revision !== next.revision) return 'full';
  if (next.length === prev.length) return 'tail';
  if (next.length === prev.length + 1) return 'append';
  return 'full';
}
