import { describe, expect, it } from 'vitest';
import { nextSelection } from './object-selection';

const order = ['a', 'b', 'c', 'd', 'e'];
const none = { shift: false, toggle: false };

describe('nextSelection', () => {
  it('plain click selects one and sets the anchor', () => {
    expect(nextSelection(order, ['a', 'b'], 'a', 'c', none)).toEqual({ ids: ['c'], anchor: 'c' });
  });

  it('Shift-click selects the whole range between anchor and click, both ends included', () => {
    const r = nextSelection(order, ['b'], 'b', 'e', { shift: true, toggle: false });
    expect(new Set(r.ids)).toEqual(new Set(['b', 'c', 'd', 'e']));
    expect(r.ids[0]).toBe('e');
    expect(r.anchor).toBe('b');
    // Upwards too, and the anchor stays for the next Shift-click.
    const up = nextSelection(order, r.ids, r.anchor, 'a', { shift: true, toggle: false });
    expect(new Set(up.ids)).toEqual(new Set(['a', 'b']));
  });

  it('Ctrl-click toggles single rows', () => {
    const r1 = nextSelection(order, ['a'], 'a', 'c', { shift: false, toggle: true });
    expect(r1.ids).toEqual(['c', 'a']);
    const r2 = nextSelection(order, r1.ids, r1.anchor, 'a', { shift: false, toggle: true });
    expect(r2.ids).toEqual(['c']);
  });

  it('Ctrl+Shift adds a range to the selection; Shift without anchor is a plain click', () => {
    const r = nextSelection(order, ['a'], 'c', 'd', { shift: true, toggle: true });
    expect(new Set(r.ids)).toEqual(new Set(['a', 'c', 'd']));
    expect(nextSelection(order, [], null, 'b', { shift: true, toggle: false }).ids).toEqual(['b']);
  });
});
