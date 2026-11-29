import { describe, expect, it } from 'vitest';
import { planStudyUpdate, type StudySnapshot } from './study-plan';

const snap = (s: Partial<StudySnapshot> = {}): StudySnapshot => ({
  generation: 1,
  length: 100,
  firstTime: 1000,
  ...s,
});

describe('planStudyUpdate', () => {
  it('patches only the tail for a live tick on the same history', () => {
    expect(planStudyUpdate(snap(), snap(), false)).toBe('tail');
  });

  it('patches the closed bar and appends on a new bar', () => {
    expect(planStudyUpdate(snap(), snap({ length: 101 }), false)).toBe('append');
  });

  it('re-sends everything after a ticker switch with an identical time grid', () => {
    // Same length and first time, but setBars replaced the history.
    expect(planStudyUpdate(snap(), snap({ generation: 2 }), false)).toBe('full');
  });

  it('re-sends everything after prepending history or several new bars', () => {
    expect(planStudyUpdate(snap(), snap({ firstTime: 400, length: 200 }), false)).toBe('full');
    expect(planStudyUpdate(snap(), snap({ length: 103 }), false)).toBe('full');
  });

  it('re-sends everything when colors change (per-point colors live in the data)', () => {
    expect(planStudyUpdate(snap(), snap(), true)).toBe('full');
  });

  it('re-sends everything when the parameters change (revision)', () => {
    expect(planStudyUpdate(snap({ revision: 'p=20' }), snap({ revision: 'p=50' }), false)).toBe(
      'full',
    );
    expect(planStudyUpdate(snap({ revision: 'p=20' }), snap({ revision: 'p=20' }), false)).toBe(
      'tail',
    );
  });

  it('starts with a full send', () => {
    expect(planStudyUpdate(null, snap(), false)).toBe('full');
  });
});
