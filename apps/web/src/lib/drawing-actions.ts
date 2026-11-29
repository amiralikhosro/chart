import type { Drawing } from '@repo/chart-core';
import { drawingHistory } from './drawing-history';
import { useWorkspace } from './store';

let seq = 0;
const newId = () => `d${Date.now().toString(36)}c${(seq++).toString(36)}`;

/** Replaces the active symbol's drawings on the chart and in the store, as one undo step. */
function apply(next: Drawing[]) {
  const s = useWorkspace.getState();
  if (!s.chart) return;
  drawingHistory.record(s.ticker, s.drawings[s.ticker] ?? [], next);
  s.chart.setDrawings(next);
  s.setDrawings(s.ticker, next);
}

const current = () => {
  const s = useWorkspace.getState();
  return s.drawings[s.ticker] ?? [];
};

/** A copy placed a little below the original, so it is visibly a new drawing. */
function offsetCopy(d: Drawing): Drawing {
  const prices = d.points.map((p) => p.price);
  const span = Math.max(...prices) - Math.min(...prices);
  const shift = span > 0 ? span * 0.1 : Math.abs(prices[0] ?? 0) * 0.004;
  return {
    ...structuredClone(d),
    id: newId(),
    locked: false,
    hidden: false,
    points: d.points.map((p) => ({ ...p, price: p.price - shift })),
  };
}

/** A copy of a drawing, on top and selected, just below the original. */
export function cloneDrawing(id: string) {
  const d = current().find((x) => x.id === id);
  if (d) paste(d);
}

let clipboard: Drawing | null = null;

/** Ctrl/⌘+C on a selected drawing (kept in memory; pastes onto any symbol). */
export function copyDrawing(id: string): boolean {
  const d = current().find((x) => x.id === id);
  if (!d) return false;
  clipboard = structuredClone(d);
  return true;
}

/** Ctrl/⌘+V: a copy of the copied drawing on the active symbol. */
export function pasteDrawing(): boolean {
  if (!clipboard) return false;
  paste(clipboard);
  clipboard = offsetCopy(clipboard); // pasting again steps further down
  return true;
}

function paste(d: Drawing) {
  const copy = offsetCopy(d);
  apply([...current(), copy]);
  useWorkspace.getState().chart?.selectDrawing(copy.id);
}

/** Drawing order: later ones are painted (and picked) on top. */
export function moveDrawing(id: string, to: 'front' | 'back') {
  const list = current();
  const d = list.find((x) => x.id === id);
  if (!d) return;
  const rest = list.filter((x) => x.id !== id);
  apply(to === 'front' ? [...rest, d] : [d, ...rest]);
}

/** A horizontal line at `price` with the current drawing style. */
export function addHorizontalLine(price: number, time: number) {
  const s = useWorkspace.getState();
  const line: Drawing = {
    id: newId(),
    tool: 'horizontal-line',
    points: [{ time, price }],
    style: { ...s.drawingStyle },
  };
  apply([...current(), line]);
}

/** Undo (or redo) the last drawing change on the active symbol; false when there is none. */
export function stepDrawingHistory(direction: 'undo' | 'redo'): boolean {
  const s = useWorkspace.getState();
  if (!s.chart) return false;
  const now = current();
  const list =
    direction === 'undo' ? drawingHistory.undo(s.ticker, now) : drawingHistory.redo(s.ticker, now);
  if (!list) return false;
  s.chart.setDrawings(list);
  s.setDrawings(s.ticker, list);
  return true;
}
