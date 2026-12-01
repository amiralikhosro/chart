import { COIN_ICONS } from './coin-icon-index';

// Longest first so FDUSD is not read as "FD" + USD.
const QUOTES = [
  'FDUSD',
  'USDT',
  'USDC',
  'BUSD',
  'TUSD',
  'USDE',
  'USD1',
  'USD',
  'DAI',
  'EUR',
  'TRY',
  'BRL',
  'GBP',
  'AUD',
  'RUB',
  'BTC',
  'ETH',
  'BNB',
] as const;
const MULTIPLIER = /^(?:1000000|100000|10000|1000)(?=[A-Z])/;

/** Base asset of an "EXCHANGE:BASEQUOTE[.P]" ticker (LBANK:GOLDUSDT.P → GOLD). */
export function baseOfTicker(ticker: string): string {
  const sym = (ticker.split(':')[1] ?? ticker).toUpperCase().replace(/\.P$/, '');
  const [first = '', second] = sym.split(/[-_/]/);
  if (second) return first; // OKX-style BTC-USDT, already split
  for (const q of QUOTES) {
    if (first.length > q.length && first.endsWith(q)) return first.slice(0, -q.length);
  }
  return first;
}

/** Local SVG for a base asset (1000PEPE → pepe), or null when the set has none. */
export function coinIconSrc(base: string): string | null {
  const b = base.toLowerCase();
  const candidates = [b, b.replace(MULTIPLIER, '')];
  for (const c of candidates) {
    if (COIN_ICONS.has(c)) return `/coins/${c}.svg`;
  }
  return null;
}
