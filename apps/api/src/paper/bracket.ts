export interface Bracketed {
  side: 'buy' | 'sell';
  limitPrice?: number | null;
  stopPrice?: number | null;
  takeProfit?: number | null;
  stopLoss?: number | null;
}

/**
 * The price an order would fill at: a limit or stop the market has already reached fills at
 * the last price, not at its own.
 */
function expectedEntry(o: Bracketed, last: number | null): number {
  const own = o.limitPrice ?? o.stopPrice;
  if (own == null) return last ?? 0;
  if (last == null) return own;
  const better = (o.side === 'buy') === (o.limitPrice != null);
  return better ? Math.min(own, last) : Math.max(own, last);
}

/**
 * Bracket sanity against the expected entry: a long's take-profit sits above it and its
 * stop-loss below. `last`: the market price, null when unknown.
 */
export function bracketError(o: Bracketed, last: number | null): string | null {
  const ref = expectedEntry(o, last);
  const long = o.side === 'buy';
  if (o.takeProfit != null && (long ? o.takeProfit <= ref : o.takeProfit >= ref))
    return `Take profit must be ${long ? 'above' : 'below'} the entry (${ref})`;
  if (o.stopLoss != null && (long ? o.stopLoss >= ref : o.stopLoss <= ref))
    return `Stop loss must be ${long ? 'below' : 'above'} the entry (${ref})`;
  return null;
}
