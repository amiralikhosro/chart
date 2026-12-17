// Building an Intl.NumberFormat is far costlier than formatting with one; legends, the
// watchlist and screener format on every tick, so keep one per precision.
const priceFormats = new Map<number, Intl.NumberFormat>();

export function formatPrice(value: number, precision = 2): string {
  let f = priceFormats.get(precision);
  if (!f) {
    f = new Intl.NumberFormat(undefined, {
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    });
    priceFormats.set(precision, f);
  }
  return f.format(value);
}

/**
 * Decimals for a price when the symbol's precision isn't known: 2 at 1 and above, else
 * enough to show 4 significant digits (0.1234, 0.00001234 for small caps), at most 20.
 */
export function autoPrecision(price: number): number {
  const a = Math.abs(price);
  if (!(a > 0) || a >= 1) return 2;
  return Math.min(20, Math.ceil(-Math.log10(a)) + 3);
}

export function formatPct(value: number): string {
  const fixed = value.toFixed(2);
  if (Number(fixed) === 0) return '0.00%'; // no "-0.00%"
  return `${value > 0 ? '+' : ''}${fixed}%`;
}

let volumeFormat: Intl.NumberFormat | null = null;

let smallFormat: Intl.NumberFormat | null = null;

export function formatVolume(value: number): string {
  if (value !== 0 && Math.abs(value) < 1) {
    // Fractions of a coin: two decimals would show an order of 0.0009 BTC as 0.
    smallFormat ??= new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
    return smallFormat.format(value);
  }
  volumeFormat ??= new Intl.NumberFormat(undefined, {
    notation: 'compact',
    maximumFractionDigits: 2,
  });
  return volumeFormat.format(value);
}

export function exchangeOf(ticker: string): string {
  return ticker.split(':')[0] ?? '';
}

export function symbolOf(ticker: string): string {
  return ticker.split(':')[1] ?? ticker;
}
