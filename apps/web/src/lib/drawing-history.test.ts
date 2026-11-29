import { describe, expect, it } from 'vitest';
import type { Drawing } from '@repo/chart-core';
import { createDrawingHistory } from './drawing-history';

const d = (id: string): Drawing => ({
  id,
  tool: 'trend-line',
  points: [],
  style: { color: '#fff', width: 1, dash: 'solid' },
});

describe('drawing history', () => {
  it('undoes and redoes per symbol', () => {
    let t = 0;
    const h = createDrawingHistory(() => (t += 1000));
    h.record('A', [], [d('a')]);
    h.record('A', [d('a')], [d('a'), d('b')]);
    expect(h.undo('A', [d('a'), d('b')])).toEqual([d('a')]);
    expect(h.undo('A', [d('a')])).toEqual([]);
    expect(h.undo('A', [])).toBeNull();
    expect(h.redo('A', [])).toEqual([d('a')]);
    expect(h.canUndo('B')).toBe(false);
  });

  it('never merges adding or removing a drawing, however fast', () => {
    const h = createDrawingHistory(() => 0);
    h.record('A', [], [d('a')]); // created a
    h.record('A', [d('a')], [d('a'), d('b')]); // cloned it
    expect(h.undo('A', [d('a'), d('b')])).toEqual([d('a')]);
    expect(h.undo('A', [d('a')])).toEqual([]);
  });

  it('keeps a quick move and a delete as separate steps', () => {
    const h = createDrawingHistory(() => 0);
    const moved: Drawing = { ...d('a'), points: [{ time: 1, price: 1 }] };
    h.record('A', [], [d('a')]); // create
    h.record('A', [d('a')], [moved]); // move
    h.record('A', [moved], []); // delete
    expect(h.undo('A', [])).toEqual([moved]);
    expect(h.undo('A', [moved])).toEqual([d('a')]);
  });

  it('merges a burst of edits into one step and clears redo on a new change', () => {
    let t = 0;
    const h = createDrawingHistory(() => t);
    const v = (n: number): Drawing => ({ ...d('a'), text: String(n) });
    h.record('A', [v(0)], [v(1)]);
    t = 100;
    h.record('A', [v(1)], [v(2)]); // same drawing again: an edit burst
    t = 200;
    h.record('A', [v(2)], [v(3)]);
    expect(h.undo('A', [v(3)])).toEqual([v(0)]);
    expect(h.canUndo('A')).toBe(false);
    t = 5000;
    h.record('A', [v(0)], [v(1)]);
    expect(h.canRedo('A')).toBe(false);
  });
});
