import { describe, expect, it } from 'vitest';
import type { IChartApi } from 'lightweight-charts';
import { SCALE, suspendInteraction } from './interaction';

function fakeChart() {
  const calls: unknown[] = [];
  return { calls, chart: { applyOptions: (o: unknown) => calls.push(o) } as unknown as IChartApi };
}

describe('suspendInteraction', () => {
  it('restores full scaling only when the last overlapping gesture ends', () => {
    const { calls, chart } = fakeChart();
    const a = suspendInteraction(chart);
    const b = suspendInteraction(chart);
    expect(calls).toHaveLength(1);
    a();
    a(); // idempotent
    expect(calls).toHaveLength(1);
    b();
    expect(calls.at(-1)).toMatchObject({ handleScale: SCALE });
  });
});
