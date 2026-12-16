import type { DepthResponse } from '@repo/types';

export interface DepthSymbol {
  ticker: string;
  exchange: string;
  base: string;
  quote: string;
  /** Perpetual swap (`asset_class = 'futures'`): the venue's derivatives book. */
  perp?: boolean;
}

type Level = [number, number];
const LEVELS = 50;
const TTL_MS = 1000;
/** A failing venue isn't asked again for this long (same IP as ingest: avoid bans). */
const FAIL_TTL_MS = 5000;

const levels = (rows: unknown): Level[] =>
  Array.isArray(rows)
    ? rows
        .map((r) => [Number((r as unknown[])[0]), Number((r as unknown[])[1])] as Level)
        .filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && q > 0)
        .slice(0, LEVELS)
    : [];

/** Venue REST endpoint for the top of the book, and how to read it. */
export function depthRequest(
  s: DepthSymbol,
): { url: string; read: (body: unknown) => [Level[], Level[]] } | null {
  const base = s.base.toUpperCase();
  const quote = s.quote.toUpperCase();
  const body = (b: unknown) => b as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (s.perp) {
    switch (s.exchange) {
      case 'BINANCE':
        return {
          url: `https://fapi.binance.com/fapi/v1/depth?symbol=${base}${quote}&limit=${LEVELS}`,
          read: (b) => [levels(body(b).bids), levels(body(b).asks)],
        };
      case 'BYBIT':
        return {
          url: `https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${base}${quote}&limit=${LEVELS}`,
          read: (b) => [levels(body(b).result?.b), levels(body(b).result?.a)],
        };
      case 'OKX':
        // Swap books are in contracts; good enough for the ladder's shape and prices.
        return {
          url: `https://www.okx.com/api/v5/market/books?instId=${base}-${quote}-SWAP&sz=${LEVELS}`,
          read: (b) => [levels(body(b).data?.[0]?.bids), levels(body(b).data?.[0]?.asks)],
        };
      default:
        return null;
    }
  }
  switch (s.exchange) {
    case 'BINANCE':
      return {
        url: `https://data-api.binance.vision/api/v3/depth?symbol=${base}${quote}&limit=${LEVELS}`,
        read: (b) => [levels(body(b).bids), levels(body(b).asks)],
      };
    case 'LBANK':
      return {
        url: `https://api.lbkex.com/v2/depth.do?symbol=${base.toLowerCase()}_${quote.toLowerCase()}&size=${LEVELS}`,
        read: (b) => [levels(body(b).data?.bids), levels(body(b).data?.asks)],
      };
    case 'BYBIT':
      return {
        url: `https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${base}${quote}&limit=${LEVELS}`,
        read: (b) => [levels(body(b).result?.b), levels(body(b).result?.a)],
      };
    case 'OKX':
      return {
        url: `https://www.okx.com/api/v5/market/books?instId=${base}-${quote}&sz=${LEVELS}`,
        read: (b) => [levels(body(b).data?.[0]?.bids), levels(body(b).data?.[0]?.asks)],
      };
    case 'COINBASE':
      return {
        url: `https://api.exchange.coinbase.com/products/${base}-${quote}/book?level=2`,
        read: (b) => [levels(body(b).bids), levels(body(b).asks)],
      };
    case 'KRAKEN': {
      const pair = `${base === 'BTC' ? 'XBT' : base === 'DOGE' ? 'XDG' : base}${quote}`;
      return {
        url: `https://api.kraken.com/0/public/Depth?pair=${pair}&count=${LEVELS}`,
        read: (b) => {
          const book = Object.values(body(b).result ?? {})[0] as
            | { bids?: unknown; asks?: unknown }
            | undefined;
          return [levels(book?.bids), levels(book?.asks)];
        },
      };
    }
    default:
      return null;
  }
}

/**
 * Order books fetched from the venue at most once a second per symbol, however many
 * viewers poll (requests in flight are shared).
 */
export function createDepthSource(fetchJson: (url: string) => Promise<unknown> = defaultFetch) {
  const cache = new Map<string, { at: number; ttl: number; value: Promise<DepthResponse> }>();
  return (s: DepthSymbol): Promise<DepthResponse> | null => {
    const req = depthRequest(s);
    if (!req) return null;
    const hit = cache.get(s.ticker);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
    const value = fetchJson(req.url).then((body) => {
      const [bids, asks] = req.read(body);
      return { ticker: s.ticker, bids, asks, time: Date.now() };
    });
    const entry = { at: Date.now(), ttl: TTL_MS, value };
    value.catch(() => {
      entry.at = Date.now();
      entry.ttl = FAIL_TTL_MS;
    });
    cache.set(s.ticker, entry);
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    return value;
  };
}

async function defaultFetch(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`depth ${res.status}`);
  return res.json();
}
