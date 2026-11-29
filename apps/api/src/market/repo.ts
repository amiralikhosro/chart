import type { Sql } from 'postgres';
import type { Bar, BarsQuery, BarsResponse, Quote, SymbolInfo } from '@repo/types';
import { barsSql } from './sql';

export interface MarketRepo {
  searchSymbols(q: string, limit: number): Promise<SymbolInfo[]>;
  bars(query: BarsQuery, nowSeconds: number): Promise<BarsResponse | null>;
  quotes(tickers: string[]): Promise<Quote[]>;
}

interface SymbolRow {
  id: number;
  ticker: string;
  name: string;
  exchange: string;
  asset_class: string;
  timezone: string;
  price_precision: number;
}

const toInfo = (r: SymbolRow): SymbolInfo => ({
  id: r.id,
  ticker: r.ticker,
  name: r.name,
  exchange: r.exchange,
  assetClass: r.asset_class as SymbolInfo['assetClass'],
  timezone: r.timezone,
  pricePrecision: r.price_precision,
});

type BarRow = Record<keyof Bar, string | number>;

export function createMarketRepo(sql: Sql): MarketRepo {
  return {
    async searchSymbols(q, limit) {
      const pattern = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
      const rows = await sql<SymbolRow[]>`
        SELECT id, ticker, name, exchange, asset_class, timezone, price_precision
        FROM market.symbols
        WHERE ticker ILIKE ${pattern} OR name ILIKE ${pattern}
        ORDER BY (split_part(ticker, ':', 2) ILIKE ${`${q}%`}) DESC, ticker
        LIMIT ${limit}`;
      return rows.map(toInfo);
    },

    async bars({ ticker, interval, to, limit }, nowSeconds) {
      const [sym] = await sql<{ id: number }[]>`
        SELECT id FROM market.symbols WHERE ticker = ${ticker}`;
      if (!sym) return null;
      const q = barsSql(interval);
      // q.table is one of two constants from barsSql, never user input.
      const [range] = await sql.unsafe<{ min: string | null }[]>(
        `SELECT extract(epoch FROM min(ts))::bigint AS min FROM ${q.table} WHERE symbol_id = $1`,
        [sym.id],
      );
      const first = range?.min == null ? null : Number(range.min);
      const upper = to ?? nowSeconds + q.stepSeconds;
      if (first == null || upper <= first) {
        return { ticker, interval, bars: [], noMoreData: true };
      }
      // Scan only the window that can hold `limit` buckets; widen once if gaps left it short.
      let from = Math.max(first, upper - limit * q.stepSeconds);
      const run = (lower: number) => sql.unsafe<BarRow[]>(q.text, [sym.id, lower, upper, limit]);
      let rows = await run(from);
      if (rows.length < limit && from > first) {
        from = first;
        rows = await run(from);
      }
      const bars: Bar[] = rows
        .map((r) => ({
          time: Number(r.time),
          open: Number(r.open),
          high: Number(r.high),
          low: Number(r.low),
          close: Number(r.close),
          volume: Number(r.volume),
        }))
        .reverse();
      const oldest = bars[0]?.time ?? upper;
      return { ticker, interval, bars, noMoreData: rows.length < limit || oldest <= first };
    },

    async quotes(tickers) {
      if (tickers.length === 0) return [];
      const rows = await sql<{ ticker: string; open: number; close: number; time: string }[]>`
        SELECT s.ticker, d.open, d.close, extract(epoch FROM d.ts)::bigint AS time
        FROM market.symbols s
        CROSS JOIN LATERAL (
          SELECT open, close, ts FROM market.bars_1d
          WHERE symbol_id = s.id ORDER BY ts DESC LIMIT 1
        ) d
        WHERE s.ticker = ANY(${tickers})`;
      return rows.map((r) => ({
        ticker: r.ticker,
        price: r.close,
        dayOpen: r.open,
        changePct: r.open === 0 ? 0 : ((r.close - r.open) / r.open) * 100,
        time: Number(r.time),
      }));
    },
  };
}
