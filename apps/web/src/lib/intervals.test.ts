import { describe, expect, it } from 'vitest';
import { Interval } from '@repo/types';
import { INTERVAL_GROUPS } from './intervals';

describe('interval groups', () => {
  it('lists every supported interval exactly once, shortest first', () => {
    expect(INTERVAL_GROUPS.flatMap((g) => g.items)).toEqual(Interval.options);
  });
});
