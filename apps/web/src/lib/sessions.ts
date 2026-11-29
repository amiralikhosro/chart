/**
 * Market session calendar: which bars fall in which session, in each market's own time zone
 * (DST included, via the browser's IANA time-zone data). The aggregation (session OHLC,
 * average) is in the engine (`session_ranges`).
 */

export interface SessionDef {
  key: string;
  name: string;
  /** IANA zone the times are in (the market's local time). */
  zone: string;
  /** Local start/end as HHMM, end exclusive; end <= start crosses midnight. */
  start: number;
  end: number;
  color: string;
}

/** Defaults: the major FX/crypto sessions at their local market hours. */
export const DEFAULT_SESSIONS: SessionDef[] = [
  {
    key: 'sydney',
    name: 'Sydney',
    zone: 'Australia/Sydney',
    start: 700,
    end: 1600,
    color: '#a855f7',
  },
  { key: 'tokyo', name: 'Tokyo', zone: 'Asia/Tokyo', start: 900, end: 1500, color: '#f43f5e' },
  { key: 'london', name: 'London', zone: 'Europe/London', start: 800, end: 1630, color: '#3b82f6' },
  {
    key: 'newyork',
    name: 'New York',
    zone: 'America/New_York',
    start: 930,
    end: 1600,
    color: '#f59e0b',
  },
];

const formatters = new Map<string, Intl.DateTimeFormat>();
function fmt(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    formatters.set(zone, f);
  }
  return f;
}

const memo = new Map<string, { minutes: number; day: number }>();

/** Local wall-clock of a UNIX time in a zone: minutes since local midnight and the day. */
export function localTime(time: number, zone: string): { minutes: number; day: number } {
  const key = `${zone}|${time}`;
  const hit = memo.get(key);
  if (hit) return hit;
  if (memo.size > 100_000) memo.clear(); // bars are re-evaluated on every recompute
  const v = computeLocal(time, zone);
  memo.set(key, v);
  return v;
}

function computeLocal(time: number, zone: string): { minutes: number; day: number } {
  const parts = fmt(zone).formatToParts(new Date(time * 1000));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  // Day number of the local calendar date (UTC days of that y/m/d).
  const day = Math.floor(Date.UTC(get('year'), get('month') - 1, get('day')) / 86_400_000);
  return { minutes: get('hour') * 60 + get('minute'), day };
}

const toMinutes = (hhmm: number) => Math.floor(hhmm / 100) * 60 + (hhmm % 100);

/**
 * Session occurrence of each bar (by its open time): the local start day of the session it
 * is in, or -1. A session crossing midnight belongs to the day it started.
 */
export function sessionIds(
  times: ArrayLike<number>,
  s: Pick<SessionDef, 'zone' | 'start' | 'end'>,
) {
  const start = toMinutes(s.start);
  const end = toMinutes(s.end);
  const wraps = end <= start;
  const out = new Float64Array(times.length);
  for (let i = 0; i < times.length; i++) {
    const { minutes, day } = localTime(times[i]!, s.zone);
    if (!wraps) out[i] = minutes >= start && minutes < end ? day : -1;
    else if (minutes >= start) out[i] = day;
    else if (minutes < end) out[i] = day - 1;
    else out[i] = -1;
  }
  return out;
}
