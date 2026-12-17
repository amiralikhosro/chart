import type { Sql } from 'postgres';
import { densifyBars, maxQuietGap, type Bar, type Interval } from '@repo/types';
import { barsSql } from './sql';

type BarRow = Record<keyof Bar, string | number>;

const alignDown = (t: number, step: number, phase = 0) =>
  Math.floor((t - phase) / step) * step + phase;

/**
 * Fixed-step intervals whose bucket grid matches `floor(unix / step) * step` (epoch
 * origin). 3D / 1W use a different origin; calendar months have no fixed step — those
 * stay sparse and rely on backfill to fill real holes.
 */
export function densifyStep(interval: Interval, stepSeconds: number | null): number | null {
  if (stepSeconds == null) return null;
  if (interval === '3D' || interval === '1W') return null;
  return stepSeconds;
}

/**
 * One page of fixed-step history as a continuous series. Base tables and `time_bucket`
 * aggregates only store slots that had trades (or source bars); after downtime or on
 * illiquid symbols that leaves holes that chart as false price gaps vs continuous
 * exchange/broker candles. A page is `limit` slots in `[to - limit*step, to)` with quiet
 * slots filled flat at the previous close (zero volume). Only the response is densified.
 *
 * Daily bars start where the venue's day does (LBank's at 16:00 UTC), so their grid takes its
 * phase from the stored bars.
 */
export async function continuousPage(
  sql: Pick<Sql, 'unsafe'>,
  symbolId: number,
  interval: Interval,
  first: number,
  upper: number,
  limit: number,
  step: number,
): Promise<{ bars: Bar[]; noMoreData: boolean }> {
  // `upper` is an exclusive end (same contract as secondsPage); snap onto the step grid.
  const phase = interval === '1D' ? first % step : 0;
  const to = alignDown(upper, step, phase);
  const pageFrom = Math.max(alignDown(first, step, phase), to - limit * step);
  if (to <= pageFrom) {
    return { bars: [], noMoreData: true };
  }
  const q = barsSql(interval);
  const seedSql = `SELECT close FROM ${q.table} WHERE symbol_id = $1 AND ts < to_timestamp($2::float8)
    ORDER BY ts DESC LIMIT 1`;
  const run = (lower: number) => sql.unsafe<BarRow[]>(q.text, [symbolId, lower, to, limit]);
  const [seedRows, initial] = await Promise.all([
    pageFrom > first ? sql.unsafe<{ close: string | number }[]>(seedSql, [symbolId, pageFrom]) : [],
    run(pageFrom),
  ]);
  let rows = initial;
  if (rows.length < limit && pageFrom > first) {
    rows = await run(first);
  }
  const real: Bar[] = rows
    .map((r) => ({
      time: Number(r.time),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: Number(r.volume),
    }))
    .reverse();
  // A long hole (venue unreachable for days) is missing data: skip it instead of drawing a flat
  // line, and page by bars, since a whole time window can fall inside it. `real` then holds
  // the newest bars before `to`, whatever their age.
  const maxGap = maxQuietGap(step);
  const gapEnds = [...real.slice(1).map((b) => b.time), to];
  if (real.some((b, i) => gapEnds[i]! - b.time - step > maxGap)) {
    const start = real[0]!.time;
    const all = densifyBars(real, { from: start, to, step, maxGap });
    return {
      bars: all.slice(-limit),
      noMoreData: rows.length < limit && all.length <= limit,
    };
  }
  const before = real.filter((b) => b.time < pageFrom);
  const seed = seedRows[0] ? Number(seedRows[0].close) : (before.at(-1)?.close ?? null);
  const inPage = real.filter((b) => b.time >= pageFrom && b.time < to);
  const bars = densifyBars(inPage, { from: pageFrom, to, seedClose: seed, step });
  const oldest = bars[0]?.time ?? to;
  return {
    bars,
    noMoreData: pageFrom <= first || oldest <= first,
  };
}
