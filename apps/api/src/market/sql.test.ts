import { describe, expect, it } from 'vitest';
import { Interval } from '@repo/types';
import { barsSql } from './sql';

describe('barsSql', () => {
  it('reads native tables directly for 1m and 1D', () => {
    expect(barsSql('1m').text).toContain('FROM market.bars_1m');
    expect(barsSql('1m').text).not.toContain('time_bucket');
    expect(barsSql('1D').text).toContain('FROM market.bars_1d');
  });

  it('buckets intraday intervals from 1m bars', () => {
    const q = barsSql('4h');
    expect(q.table).toBe('market.bars_1m');
    expect(q.text).toContain("time_bucket(INTERVAL '4 hours', ts)");
    expect(q.stepSeconds).toBe(14_400);
  });

  it('snaps the scan window to a bucket boundary so the oldest bucket is complete', () => {
    expect(barsSql('1h').text).toContain(
      "ts >= time_bucket(INTERVAL '1 hour', to_timestamp($2::float8))",
    );
    expect(barsSql('1M').text).toContain(
      "ts >= time_bucket(INTERVAL '1 month', to_timestamp($2::float8), 'UTC')",
    );
  });

  it('uses the timezone form for month buckets', () => {
    expect(barsSql('1M').text).toContain("time_bucket(INTERVAL '1 month', ts, 'UTC')");
    expect(barsSql('1W').table).toBe('market.bars_1d');
  });

  it('produces SQL for every interval without unresolved placeholders', () => {
    for (const i of Interval.options) {
      expect(barsSql(i).text).not.toMatch(/\{|undefined/);
    }
  });
});
