import { describe, expect, it, vi } from 'vitest';
import { continuousPage, densifyStep } from './continuous';

/** Fake `sql.unsafe`: newest-first rows for the bars query, one row for the seed query. */
function fakeSql(rows: Record<string, number>[], seed: number | null) {
  const unsafe = vi.fn(async (text: string) =>
    text.includes('LIMIT 1') && text.includes('ORDER BY ts DESC')
      ? seed == null
        ? []
        : [{ close: seed }]
      : rows,
  );
  return { unsafe } as unknown as Parameters<typeof continuousPage>[0] & { unsafe: typeof unsafe };
}

const row = (time: number, close: number) => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: 3,
});

describe('densifyStep', () => {
  it('skips week/month-style intervals that are not epoch-aligned', () => {
    expect(densifyStep('1m', 60)).toBe(60);
    expect(densifyStep('1h', 3600)).toBe(3600);
    expect(densifyStep('1D', 86_400)).toBe(86_400);
    expect(densifyStep('3D', 259_200)).toBeNull();
    expect(densifyStep('1W', 604_800)).toBeNull();
    expect(densifyStep('1M', null)).toBeNull();
  });
});

describe('continuousPage', () => {
  it('fills quiet 1m slots after a downtime hole', async () => {
    // Window [660, 960): five minutes; real trades only at 600 (before) and 900.
    const sql = fakeSql([row(900, 102), row(600, 100)], 99);
    const page = await continuousPage(sql, 1, '1m', 0, 960, 5, 60);
    expect(page.bars.map((b) => [b.time, b.close, b.volume])).toEqual([
      [660, 99, 0],
      [720, 99, 0],
      [780, 99, 0],
      [840, 99, 0],
      [900, 102, 3],
    ]);
    expect(page.noMoreData).toBe(false);
  });

  it('keeps the daily grid of venues whose day starts at another hour', async () => {
    const day = 86_400;
    const first = 10 * day + 57_600; // LBank: 16:00 UTC
    const rows = [row(first + 2 * day, 3), row(first + day, 2), row(first, 1)];
    const now = first + 2 * day + 3600;
    const page = await continuousPage(fakeSql(rows, null), 1, '1D', first, now + day, 5, day);
    expect(page.bars.map((b) => [b.time, b.volume])).toEqual([
      [first, 3],
      [first + day, 3],
      [first + 2 * day, 3],
    ]);
  });

  it('skips a hole of days instead of drawing a flat line, and keeps paging', async () => {
    const day = 86_400;
    const sql = fakeSql([row(20 * day, 44), row(20 * day - 7200, 43), row(5 * day, 60)], 60);
    const page = await continuousPage(sql, 1, '1h', 0, 20 * day + 3600, 5, 3600);
    expect(page.bars.map((b) => [b.time, b.close])).toEqual([
      [5 * day, 60],
      [20 * day - 7200, 43],
      [20 * day - 3600, 43],
      [20 * day, 44],
    ]);
    expect(page.noMoreData).toBe(true);
  });

  it('queries a seed before the page window', async () => {
    const sql = fakeSql([], 5);
    await continuousPage(sql, 7, '1m', 0, 600, 5, 60);
    expect(sql.unsafe).toHaveBeenCalledWith(
      expect.stringContaining('ORDER BY ts DESC LIMIT 1'),
      [7, 300],
    );
  });

  it('stops densifying before the first stored bar', async () => {
    const sql = fakeSql([row(720, 9)], null);
    const page = await continuousPage(sql, 1, '1m', 600, 900, 10, 60);
    expect(page.noMoreData).toBe(true);
    expect(page.bars[0]?.time).toBe(720);
    expect(page.bars.at(-1)?.time).toBe(840);
  });
});
