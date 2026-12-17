export interface Bracketed {
  side: 'buy' | 'sell';
  limitPrice?: number | null;
  stopPrice?: number | null;
  takeProfit?: number | null;
  stopLoss?: number | null;
}

/**
 * Bracket sanity against the order's reference price (its limit/stop, or the last price
 * for market orders): a long's take-profit sits above and its stop-loss below.
 */
export function bracketError(o: Bracketed, last: number): string | null {
  const ref = o.limitPrice ?? o.stopPrice ?? last;
  const long = o.side === 'buy';
  if (o.takeProfit != null && (long ? o.takeProfit <= ref : o.takeProfit >= ref))
    return `Take profit must be ${long ? 'above' : 'below'} the entry (${ref})`;
  if (o.stopLoss != null && (long ? o.stopLoss >= ref : o.stopLoss <= ref))
    return `Stop loss must be ${long ? 'below' : 'above'} the entry (${ref})`;
  return null;
}
