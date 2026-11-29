import { z } from 'zod';
import {
  BarsResponse,
  ExchangeInfo,
  ScreenerResponse,
  SymbolOverview,
  type ScreenerQuery,
} from '@repo/types';
import { API_URL } from './config';

/** URL-safe symbol slug: `BINANCE:BTCUSDT` ↔ `BINANCE-BTCUSDT` (exchanges never contain `-`). */
export const tickerToSlug = (ticker: string) => ticker.replace(':', '-');
export const slugToTicker = (slug: string) => decodeURIComponent(slug).replace('-', ':');
export const symbolPath = (ticker: string) => `/symbols/${tickerToSlug(ticker)}`;
/** Opens the chart workspace on a symbol. */
export const chartPath = (ticker: string) => `/?${new URLSearchParams({ symbol: ticker })}`;

export type ScreenerParams = Partial<ScreenerQuery>;

export function screenerSearch(params: ScreenerParams): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') q.set(k, String(v));
  }
  return q.toString();
}

export async function fetchScreener(params: ScreenerParams, signal?: AbortSignal) {
  const res = await fetch(
    `${API_URL}/v1/screener?${screenerSearch(params)}`,
    signal ? { signal } : {},
  );
  if (!res.ok) throw new Error(`screener → ${res.status}`);
  return ScreenerResponse.parse(await res.json());
}

export async function fetchExchanges(signal?: AbortSignal) {
  const res = await fetch(`${API_URL}/v1/exchanges`, signal ? { signal } : {});
  if (!res.ok) throw new Error(`exchanges → ${res.status}`);
  return z.object({ exchanges: z.array(ExchangeInfo) }).parse(await res.json()).exchanges;
}

/** Server-side fetches (symbol pages, sitemap): revalidated, never throws on 404. */
export async function fetchOverview(ticker: string, revalidate = 30) {
  const res = await fetch(`${API_URL}/v1/symbols/${encodeURIComponent(ticker)}/overview`, {
    next: { revalidate },
  });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`overview → ${res.status}`);
  return SymbolOverview.parse(await res.json());
}

export async function fetchScreenerServer(params: ScreenerParams, revalidate = 3600) {
  const res = await fetch(`${API_URL}/v1/screener?${screenerSearch(params)}`, {
    next: { revalidate },
  });
  if (!res.ok) throw new Error(`screener → ${res.status}`);
  return ScreenerResponse.parse(await res.json()).rows;
}

export async function fetchDailyBars(ticker: string, limit = 365, revalidate = 300) {
  const q = new URLSearchParams({ ticker, interval: '1D', limit: String(limit) });
  const res = await fetch(`${API_URL}/v1/bars?${q}`, { next: { revalidate } });
  if (!res.ok) return [];
  return BarsResponse.parse(await res.json()).bars;
}
