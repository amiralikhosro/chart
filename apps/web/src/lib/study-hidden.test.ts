import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT_STATE, useWorkspace } from './store';

describe('study visibility', () => {
  beforeEach(() => {
    useWorkspace.getState().applyLayout(structuredClone(DEFAULT_LAYOUT_STATE));
  });

  const studies = () => useWorkspace.getState().studies;

  it('hides and shows a study without removing it', () => {
    const { addStudy, setStudyHidden } = useWorkspace.getState();
    const uid = addStudy('sma', { period: 20 });
    const count = studies().length;
    setStudyHidden(uid, true);
    expect(studies()).toHaveLength(count);
    expect(studies().find((x) => x.uid === uid)?.hidden).toBe(true);
    // Only that study is touched.
    expect(studies().filter((x) => x.hidden)).toHaveLength(1);
    setStudyHidden(uid, false);
    expect(studies().find((x) => x.uid === uid)).toEqual({
      uid,
      type: 'sma',
      params: { period: 20 },
    });
  });

  it('keeps the flag on the chart record that is persisted and saved in layouts', () => {
    const { addStudy, setStudyHidden } = useWorkspace.getState();
    const uid = addStudy('rsi');
    setStudyHidden(uid, true);
    const chart = useWorkspace.getState().charts.find((c) => c.studies.some((x) => x.uid === uid));
    expect(chart?.studies.find((x) => x.uid === uid)?.hidden).toBe(true);
  });
});
