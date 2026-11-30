import { intervalMonths, intervalSeconds, type Interval } from '@repo/types';

/** Zones offered for the chart clock and time axis ('local' = the browser's own). */
export const TIME_ZONES: { id: string; label: string }[] = [
  { id: 'local', label: 'Local' },
  { id: 'UTC', label: 'UTC' },
  { id: 'America/New_York', label: 'New York' },
  { id: 'America/Chicago', label: 'Chicago' },
  { id: 'America/Los_Angeles', label: 'Los Angeles' },
  { id: 'Europe/London', label: 'London' },
  { id: 'Europe/Berlin', label: 'Berlin' },
  { id: 'Europe/Istanbul', label: 'Istanbul' },
  { id: 'Asia/Dubai', label: 'Dubai' },
  { id: 'Asia/Tehran', label: 'Tehran' },
  { id: 'Asia/Kolkata', label: 'Kolkata' },
  { id: 'Asia/Singapore', label: 'Singapore' },
  { id: 'Asia/Hong_Kong', label: 'Hong Kong' },
  { id: 'Asia/Shanghai', label: 'Shanghai' },
  { id: 'Asia/Tokyo', label: 'Tokyo' },
  { id: 'Australia/Sydney', label: 'Sydney' },
];

export const resolveZone = (zone: string) =>
  zone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone;

/** "UTC+3", "UTC-4:30", "UTC" for a zone at a moment. */
export function utcOffsetLabel(zone: string, at = new Date()): string {
  const part = new Intl.DateTimeFormat('en-US', {
    timeZone: resolveZone(zone),
    timeZoneName: 'shortOffset',
  })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName')?.value;
  // ICU spells UTC itself "GMT" or "GMT+0" depending on version.
  return (part ?? 'GMT').replace('GMT', 'UTC').replace(/^UTC[+-]0$/, 'UTC');
}

/** Which interval kind a chart interval is (per-timeframe drawing visibility). */
export function intervalKind(
  interval: Interval,
): 'minutes' | 'hours' | 'days' | 'weeks' | 'months' {
  // 1s shares the minutes drawing-visibility bucket (no separate 'seconds' kind yet).
  if (interval === '1s' || interval.endsWith('m')) return 'minutes';
  if (interval.endsWith('h')) return 'hours';
  if (interval.endsWith('D')) return 'days';
  if (interval === '1W') return 'weeks';
  return 'months';
}

/**
 * When a bar that opened at `barTime` closes (UNIX s): months are calendar months (UTC),
 * 1M/3M/6M/12M alike (a bar opens on the first day of its month group).
 */
export function barCloseTime(interval: Interval): (barTime: number) => number {
  const step = intervalSeconds(interval);
  if (step !== null) return (t) => t + step;
  const months = intervalMonths(interval) ?? 1;
  return (t) => {
    const d = new Date(t * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1) / 1000;
  };
}
