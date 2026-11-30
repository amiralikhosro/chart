import type { Drawing } from '@repo/chart-core';
import { drawingHistory } from './drawing-history';
import { useWorkspace } from './store';
import { toolDefaultsOf } from './drawing-presets';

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

/** Copies of drawings, on top, just below the originals; the first copy is selected. */
export function cloneDrawing(id: string | string[]) {
  const ids = new Set(Array.isArray(id) ? id : [id]);
  const list = current().filter((x) => ids.has(x.id));
  if (list.length) paste(list);
}

let clipboard: Drawing[] = [];

/** Ctrl/⌘+C on the selected drawings (kept in memory; pastes onto any symbol). */
export function copyDrawing(id: string | string[]): boolean {
  const ids = new Set(Array.isArray(id) ? id : [id]);
  const list = current().filter((x) => ids.has(x.id));
  if (!list.length) return false;
  clipboard = structuredClone(list);
  return true;
}

/** Ctrl/⌘+V: copies of the copied drawings on the active symbol. */
export function pasteDrawing(): boolean {
  if (!clipboard.length) return false;
  paste(clipboard);
  clipboard = clipboard.map(offsetCopy); // pasting again steps further down
  return true;
}

function paste(list: Drawing[]) {
  const copies = list.map(offsetCopy);
  apply([...current(), ...copies]);
  useWorkspace.getState().chart?.selectDrawing(copies[0]!.id);
}

/** One patch to several drawings, as one undo step (style or lock of a multi-selection). */
export function patchDrawings(ids: string[], patch: (d: Drawing) => Partial<Drawing>) {
  const set = new Set(ids);
  apply(current().map((d) => (set.has(d.id) ? { ...d, ...patch(d) } : d)));
}

/** Drawing order: later ones are painted (and picked) on top. */
export function moveDrawing(id: string, to: 'front' | 'back') {
  const list = current();
  const d = list.find((x) => x.id === id);
  if (!d) return;
  const rest = list.filter((x) => x.id !== id);
  apply(to === 'front' ? [...rest, d] : [d, ...rest]);
}

/** A horizontal line at `price`: the tool's default preset if it has one, else the current style. */
export function addHorizontalLine(price: number, time: number) {
  const s = useWorkspace.getState();
  const preset = toolDefaultsOf(s.toolPresets, s.toolDefaultPresets)['horizontal-line'];
  const line: Drawing = {
    id: newId(),
    tool: 'horizontal-line',
    points: [{ time, price }],
    style: { ...(preset?.style ?? s.drawingStyle) },
    ...(preset?.options && { options: structuredClone(preset.options) }),
    ...(preset?.text !== undefined && { text: preset.text }),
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

/** Delete these drawings (locked ones too: the user picked them in the list), one undo step. */
export function removeDrawings(ids: readonly string[]) {
  const set = new Set(ids);
  apply(current().filter((d) => !set.has(d.id)));
}
