import { describe, expect, it } from 'vitest';
import { localTime, sessionIds } from './sessions';

const utc = (iso: string) => Date.parse(iso) / 1000;

describe('market session calendar', () => {
  it('follows London DST: 08:00 local is 08:00 UTC in winter, 07:00 UTC in summer', () => {
    const s = { zone: 'Europe/London', start: 800, end: 1630 };
    const winter = sessionIds([utc('2026-01-15T07:00Z'), utc('2026-01-15T08:00Z')], s);
    expect([...winter].map((v) => v >= 0)).toEqual([false, true]);
    const summer = sessionIds([utc('2026-07-15T06:00Z'), utc('2026-07-15T07:00Z')], s);
    expect([...summer].map((v) => v >= 0)).toEqual([false, true]);
  });

  it('handles the New York DST switch weeks (March and November)', () => {
    const s = { zone: 'America/New_York', start: 930, end: 1600 };
    // 2026-03-06 (EST, UTC-5): 14:30Z is 09:30. 2026-03-09 (EDT, UTC-4): 13:30Z is 09:30.
    const ids = sessionIds(
      [utc('2026-03-06T14:30Z'), utc('2026-03-09T13:30Z'), utc('2026-03-09T13:00Z')],
      s,
    );
    expect([...ids].map((v) => v >= 0)).toEqual([true, true, false]);
    // 2026-11-02 back on EST: 14:30Z is 09:30, 13:30Z is 08:30.
    const nov = sessionIds([utc('2026-11-02T14:30Z'), utc('2026-11-02T13:30Z')], s);
    expect([...nov].map((v) => v >= 0)).toEqual([true, false]);
  });

  it('groups a session crossing midnight under the day it started', () => {
    const s = { zone: 'UTC', start: 2200, end: 300 };
    const ids = sessionIds(
      [utc('2026-05-01T22:00Z'), utc('2026-05-02T01:00Z'), utc('2026-05-02T04:00Z')],
      s,
    );
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).toBe(-1);
  });

  it('Sydney local day differs from the UTC day', () => {
    // 2026-06-01 22:00Z is 08:00 on 2 June in Sydney (AEST, UTC+10).
    const t = localTime(utc('2026-06-01T22:00Z'), 'Australia/Sydney');
    expect(t.minutes).toBe(8 * 60);
    expect(t.day).toBe(Date.UTC(2026, 5, 2) / 86_400_000);
  });
});
