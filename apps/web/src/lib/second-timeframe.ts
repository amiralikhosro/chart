import { Interval, type SecondaryPair } from '@repo/types';

/** Intervals offered for a second timeframe, shortest first (every supported interval). */
export const SECOND_TF_INTERVALS: readonly Interval[] = Interval.options;

/** The higher timeframe a trader usually wants as context for each interval. */
const HIGHER: Record<Interval, Interval> = {
  '1s': '1m',
  '1m': '15m',
  '2m': '15m',
  '3m': '15m',
  '5m': '1h',
  '10m': '1h',
  '15m': '1h',
  '30m': '4h',
  '45m': '4h',
  '1h': '4h',
  '2h': '1D',
  '3h': '1D',
  '4h': '1D',
  '6h': '1D',
  '8h': '1D',
  '12h': '1W',
  '1D': '1W',
  '3D': '1M',
  '1W': '1M',
  '1M': '1W',
  '3M': '1M',
  '6M': '1M',
  '12M': '3M',
};

/** Default second timeframe for a primary interval (the monthly chart gets weekly). */
export function higherInterval(interval: Interval): Interval {
  return HIGHER[interval];
}

/** Whether a chart is the second-timeframe chart or its primary. */
export function inPair(pair: SecondaryPair | null, id: string): boolean {
  return pair !== null && (pair.chart === id || pair.primary === id);
}

/** The other chart of the pair (null when `id` isn't in it). */
export function partnerOf(pair: SecondaryPair | null, id: string): string | null {
  if (!pair) return null;
  return pair.chart === id ? pair.primary : pair.primary === id ? pair.chart : null;
}

export type PaneRole = 'primary' | 'secondary';

export function roleOf(pair: SecondaryPair | null, id: string): PaneRole | null {
  if (!pair) return null;
  return pair.chart === id ? 'secondary' : pair.primary === id ? 'primary' : null;
}

/** Drops a pair whose charts are no longer both in the grid. */
export function normalizePair(
  pair: SecondaryPair | null | undefined,
  chartIds: readonly string[],
): SecondaryPair | null {
  if (!pair || pair.chart === pair.primary) return null;
  return chartIds.includes(pair.chart) && chartIds.includes(pair.primary) ? pair : null;
}
