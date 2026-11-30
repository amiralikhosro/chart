import { describe, expect, it } from 'vitest';
import { Interval } from '@repo/types';
import { barsSql } from './sql';

describe('barsSql', () => {
  it('reads native tables directly for 1s, 1m and 1D', () => {
    expect(barsSql('1s').text).toContain('FROM market.bars_1s');
    expect(barsSql('1s').text).not.toContain('time_bucket');
    expect(barsSql('1s').stepSeconds).toBe(1);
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

  it('buckets the new intraday intervals from 1m bars', () => {
    const expected: Record<string, string> = {
      '2m': '2 minutes',
      '10m': '10 minutes',
      '45m': '45 minutes',
      '3h': '3 hours',
      '6h': '6 hours',
      '8h': '8 hours',
      '12h': '12 hours',
    };
    for (const [i, bucket] of Object.entries(expected)) {
      const q = barsSql(i as Interval);
      expect(q.table).toBe('market.bars_1m');
      expect(q.text).toContain(`time_bucket(INTERVAL '${bucket}', ts)`);
    }
    expect(barsSql('45m').stepSeconds).toBe(2700);
    expect(barsSql('6h').stepSeconds).toBe(21_600);
  });

  it('buckets 3D from daily bars and 3M/6M/12M as UTC calendar months', () => {
    expect(barsSql('3D').table).toBe('market.bars_1d');
    expect(barsSql('3D').text).toContain("time_bucket(INTERVAL '3 days', ts)");
    for (const [i, bucket] of [
      ['3M', '3 months'],
      ['6M', '6 months'],
      ['12M', '12 months'],
    ] as const) {
      const q = barsSql(i);
      expect(q.table).toBe('market.bars_1d');
      expect(q.text).toContain(`time_bucket(INTERVAL '${bucket}', ts, 'UTC')`);
      expect(q.text).toContain(
        `ts >= time_bucket(INTERVAL '${bucket}', to_timestamp($2::float8), 'UTC')`,
      );
    }
    expect(barsSql('3M').stepSeconds).toBeGreaterThanOrEqual(89 * 86_400);
  });

  it('produces SQL for every interval without unresolved placeholders', () => {
    for (const i of Interval.options) {
      expect(barsSql(i).text).not.toMatch(/\{|undefined/);
    }
  });
});
