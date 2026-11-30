import { describe, expect, it, vi } from 'vitest';
import { secondsPage } from './seconds';

/** Fake `sql.unsafe`: newest-first rows for the bars query, one row for the seed query. */
function fakeSql(rows: Record<string, number>[], seed: number | null) {
  const unsafe = vi.fn(async (text: string) =>
    text.includes('LIMIT 1') ? (seed == null ? [] : [{ close: seed }]) : rows,
  );
  return { unsafe } as unknown as Parameters<typeof secondsPage>[0] & { unsafe: typeof unsafe };
}

const row = (time: number, close: number) => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: 3,
});

describe('secondsPage', () => {
  it('returns `limit` continuous seconds for a sparse symbol', async () => {
    // Gold: two trades in a 500 s window.
    const sql = fakeSql([row(1400, 2001), row(1100, 2000)], 1999);
    const page = await secondsPage(sql, 1, 0, 1500, 500);
    expect(page.bars).toHaveLength(500);
    expect(page.bars[0]).toMatchObject({ time: 1000, close: 1999, volume: 0 });
    expect(page.bars.find((b) => b.time === 1100)).toMatchObject({ close: 2000, volume: 3 });
    expect(page.bars.at(-1)).toMatchObject({ time: 1499, close: 2001, volume: 0 });
    expect(page.noMoreData).toBe(false);
  });

  it('queries the window [upper - limit, upper) plus a seed before it', async () => {
    const sql = fakeSql([], 5);
    await secondsPage(sql, 7, 0, 1500, 500);
    expect(sql.unsafe).toHaveBeenCalledWith(expect.any(String), [7, 1000, 1500, 500]);
    expect(sql.unsafe).toHaveBeenCalledWith(expect.stringContaining('LIMIT 1'), [7, 1000]);
  });

  it('stops at the first stored bar', async () => {
    const sql = fakeSql([row(120, 9)], null);
    const page = await secondsPage(sql, 1, 100, 200, 500);
    expect(page.noMoreData).toBe(true);
    expect(page.bars[0]?.time).toBe(120); // nothing to carry before the first trade
    expect(page.bars.at(-1)?.time).toBe(199);
  });
});
