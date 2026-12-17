/**
 * Time-zone aware time labels: calendar parts per bar (cached), tick weights for the time
 * axis and the crosshair label. Data times are UTC seconds; the zone is an IANA name.
 */

export interface TimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export class TimeFormat {
  private readonly parts: Intl.DateTimeFormat;
  private readonly monthName: Intl.DateTimeFormat;
  private readonly weekday: Intl.DateTimeFormat;
  private readonly cache = new Map<number, TimeParts>();
  readonly zone: string;

  /** Throws on an unknown zone. */
  constructor(zone: string) {
    this.zone = zone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone;
    const timeZone = this.zone;
    this.parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    this.monthName = new Intl.DateTimeFormat(undefined, { timeZone, month: 'short' });
    this.weekday = new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'short' });
  }

  partsOf(t: number): TimeParts {
    let p = this.cache.get(t);
    if (p) return p;
    const out: Record<string, number> = {};
    for (const part of this.parts.formatToParts(new Date(t * 1000))) {
      if (part.type !== 'literal') out[part.type] = Number(part.value);
    }
    p = {
      year: out.year ?? 1970,
      month: out.month ?? 1,
      day: out.day ?? 1,
      hour: (out.hour ?? 0) % 24,
      minute: out.minute ?? 0,
      second: out.second ?? 0,
    };
    if (this.cache.size > 50_000) this.cache.clear();
    this.cache.set(t, p);
    return p;
  }

  /**
   * Crosshair / drawing label, e.g. "Sat 28 Nov '26 06:00": date only for daily+ bars,
   * seconds for sub-minute bars.
   */
  full(t: number, step: number): string {
    const d = new Date(t * 1000);
    const p = this.partsOf(t);
    const two = (n: number) => String(n).padStart(2, '0');
    const date = `${this.weekday.format(d)} ${p.day} ${this.monthName.format(d)} '${two(p.year % 100)}`;
    if (step >= 86_400) return date;
    const time = `${two(p.hour)}:${two(p.minute)}`;
    return step < 60 ? `${date}  ${time}:${two(p.second)}` : `${date}  ${time}`;
  }

  /** Tick label text for a tick of `weight` (see tickWeight). */
  tickLabel(t: number, weight: number): string {
    const p = this.partsOf(t);
    const two = (n: number) => String(n).padStart(2, '0');
    if (weight >= W_YEAR) return String(p.year);
    if (weight >= W_MONTH) return this.monthName.format(new Date(t * 1000));
    if (weight >= W_DAY) return String(p.day);
    if (weight >= W_MINUTE) return `${two(p.hour)}:${two(p.minute)}`;
    return `${two(p.hour)}:${two(p.minute)}:${two(p.second)}`;
  }
}

export const W_YEAR = 90;
export const W_MONTH = 80;
export const W_DAY = 70;
export const W_HOUR = 50;
export const W_MINUTE = 30;
export const W_SECOND = 10;

/**
 * How significant a bar's time is as a tick: the largest calendar unit that changed since the
 * previous bar, plus a bonus for round values (12:00 beats 13:00, :30 beats :20).
 */
export function tickWeight(p: TimeParts, prev: TimeParts | null): number {
  if (!prev) return W_DAY;
  // Days, months and years rank among themselves too. Equal ranks would be picked from the left
  // edge of the screen, and labels and grid lines would jump while the chart is panned.
  if (p.year !== prev.year)
    return W_YEAR + (p.year % 10 === 0 ? 3 : p.year % 5 === 0 ? 2 : 1 - (p.year % 2));
  if (p.month !== prev.month) return W_MONTH + (p.month === 7 ? 2 : p.month % 3 === 1 ? 1 : 0);
  if (p.day !== prev.day) {
    const d = p.day - 1;
    return W_DAY + (d % 16 === 0 ? 4 : d % 8 === 0 ? 3 : d % 4 === 0 ? 2 : d % 2 === 0 ? 1 : 0);
  }
  const round = (v: number, steps: number[]) => {
    for (let i = 0; i < steps.length; i++) if (v % steps[i]! === 0) return steps.length - i;
    return 0;
  };
  if (p.hour !== prev.hour) return W_HOUR + round(p.hour, [12, 6, 3, 2]) * 3;
  if (p.minute !== prev.minute) return W_MINUTE + round(p.minute, [30, 15, 10, 5, 2]) * 3;
  return W_SECOND + round(p.second, [30, 15, 10, 5]) * 3;
}

/**
 * Picks tick bars at least `minGap` px apart, most significant first; ties keep the earlier
 * bar. `xs[i]` / `weights[i]` describe the candidate bars in index order.
 */
export function pickTicks(
  xs: readonly number[],
  weights: readonly number[],
  minGap: number,
): number[] {
  const order = xs.map((_, i) => i).sort((a, b) => weights[b]! - weights[a]! || a - b);
  const chosen: number[] = [];
  const taken: number[] = []; // sorted xs of chosen ticks
  for (const i of order) {
    const x = xs[i]!;
    // Binary search the neighbours of x among the taken positions.
    let lo = 0;
    let hi = taken.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (taken[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    const left = taken[lo - 1];
    const right = taken[lo];
    if ((left !== undefined && x - left < minGap) || (right !== undefined && right - x < minGap))
      continue;
    taken.splice(lo, 0, x);
    chosen.push(i);
  }
  return chosen.sort((a, b) => a - b);
}
