export function formatPrice(value: number, precision = 2): string {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}

/**
 * Decimals for a price when the symbol's precision isn't known: 2 at 1 and above, else
 * enough to show 4 significant digits (0.1234, 0.00001234 for small caps), at most 10.
 */
export function autoPrecision(price: number): number {
  const a = Math.abs(price);
  if (!(a > 0) || a >= 1) return 2;
  return Math.min(10, Math.ceil(-Math.log10(a)) + 3);
}

export function formatPct(value: number): string {
  const fixed = value.toFixed(2);
  if (Number(fixed) === 0) return '0.00%'; // no "-0.00%"
  return `${value > 0 ? '+' : ''}${fixed}%`;
}

export function formatVolume(value: number): string {
  return Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 }).format(
    value,
  );
}

export function exchangeOf(ticker: string): string {
  return ticker.split(':')[0] ?? '';
}

export function symbolOf(ticker: string): string {
  return ticker.split(':')[1] ?? ticker;
}
