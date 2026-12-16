import { z } from 'zod';
import { BarsResponse, Quote, SymbolInfo, type Interval, type ScreenerQuery } from '@repo/types';
import { API_URL } from './config';

async function get<T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, signal ? { signal } : {});
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}`);
  return schema.parse(await res.json());
}

export interface FetchBarsArgs {
  ticker: string;
  interval: Interval;
  to?: number;
  limit?: number;
  signal?: AbortSignal;
}

export function fetchBars({ ticker, interval, to, limit = 1000, signal }: FetchBarsArgs) {
  const q = new URLSearchParams({ ticker, interval, limit: String(limit) });
  if (to !== undefined) q.set('to', String(to));
  return get(`/v1/bars?${q}`, BarsResponse, signal);
}

export function searchSymbols(
  q: string,
  signal?: AbortSignal,
  exchange?: string,
  limit = 20,
  market?: ScreenerQuery['market'],
) {
  const params = new URLSearchParams({ q, limit: String(limit) });
  if (exchange) params.set('exchange', exchange);
  if (market) params.set('market', market);
  return get(`/v1/symbols?${params}`, z.object({ symbols: z.array(SymbolInfo) }), signal).then(
    (r) => r.symbols,
  );
}

export function fetchQuotes(tickers: string[], signal?: AbortSignal) {
  return get(
    `/v1/quotes?${new URLSearchParams({ tickers: tickers.join(',') })}`,
    z.object({ quotes: z.array(Quote) }),
    signal,
  ).then((r) => r.quotes);
}
