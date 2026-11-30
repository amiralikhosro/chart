import { describe, expect, it } from 'vitest';
import { Holds } from './interaction';

describe('Holds', () => {
  it('stays active until the last overlapping hold is released', () => {
    const h = new Holds();
    const a = h.hold();
    const b = h.hold();
    expect(h.active).toBe(true);
    a();
    a(); // idempotent
    expect(h.active).toBe(true);
    b();
    expect(h.active).toBe(false);
  });
});
