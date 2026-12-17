export interface SearchOption {
  value: string;
  label: string;
  /** Quiet text after the label; searched too. */
  detail?: string | undefined;
  /** Heading shown above the first option of each run of the same group; searched too. */
  group?: string | undefined;
}

/** Options containing every typed word, in any order; matches at the label's start come first. */
export function filterOptions<T extends SearchOption>(options: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  const words = q.split(/\s+/);
  const hits = options.filter((o) => {
    const text = `${o.label} ${o.detail ?? ''} ${o.group ?? ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const starts = (o: T) => o.label.toLowerCase().startsWith(words[0]!);
  // Groups stay together, so their headings appear once.
  const groups = [...new Set(hits.map((o) => o.group))];
  return groups.flatMap((g) => {
    const rows = hits.filter((o) => o.group === g);
    return [...rows.filter(starts), ...rows.filter((o) => !starts(o))];
  });
}

/** What each exchange lists, so "crypto" or "stocks" finds the right ones. */
export const EXCHANGE_DETAIL: Record<string, string> = {
  BINANCE: 'Crypto',
  LBANK: 'Crypto',
  BYBIT: 'Crypto',
  OKX: 'Crypto',
  COINBASE: 'Crypto',
  KRAKEN: 'Crypto',
  NYSE: 'US stocks',
  NASDAQ: 'US stocks',
  ARCA: 'US ETFs',
  FOREX: 'Currencies',
  INDEX: 'Indices',
  DUKASCOPY: 'Spot metals and oil',
  COMEX: 'Metal futures',
  NYMEX: 'Energy futures',
  HKEX: 'Hong Kong stocks',
  SIX: 'Swiss stocks',
  TSE: 'Tokyo stocks',
  XETRA: 'German stocks',
};
