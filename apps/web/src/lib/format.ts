export function formatPrice(value: number, precision = 2): string {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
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
