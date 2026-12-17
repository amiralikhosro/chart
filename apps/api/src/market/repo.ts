import type { Sql } from 'postgres';
import {
  PerformancePeriod,
  intervalSeconds,
  type Bar,
  type BarsQuery,
  type BarsResponse,
  type DepthResponse,
  type ExchangeInfo,
  type Quote,
  type ScreenerQuery,
  type ScreenerResponse,
  type ScreenerRow,
  type SymbolInfo,
  type SymbolOverview,
} from '@repo/types';

type SymbolMarket = NonNullable<ScreenerQuery['market']>;
import { continuousPage, densifyStep } from './continuous';
import { createDepthSource } from './depth';
import { PERIOD_SQL, screenerSql } from './screener';
import { secondsPage } from './seconds';
import { barsSql } from './sql';

export interface MarketRepo {
  /** Tracked symbols first, then by ticker; `exchange` and `market` narrow the list. */
  searchSymbols(
    q: string,
    limit: number,
    exchange?: string,
    market?: SymbolMarket,
  ): Promise<SymbolInfo[]>;
  bars(query: BarsQuery, nowSeconds: number): Promise<BarsResponse | null>;
  quotes(tickers: string[]): Promise<Quote[]>;
  screener(query: ScreenerQuery): Promise<ScreenerResponse>;
  exchanges(): Promise<ExchangeInfo[]>;
  /** Top of the venue's order book (null for unknown/untracked symbols). */
  depth(ticker: string): Promise<DepthResponse | null>;
  overview(ticker: string): Promise<SymbolOverview | null>;
}

const num = (v: unknown) => (v == null ? null : Number(v));
const pct = (price: number | null, base: number | null) =>
  price == null || base == null || base === 0 ? null : (price / base - 1) * 100;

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

export function createMarketRepo(sql: Sql, depthSource = createDepthSource()): MarketRepo {
  return {
    async searchSymbols(q, limit, exchange, market) {
      const pattern = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
      const ex = exchange ?? null;
      const mkt = market ?? null;
      // An empty query on every market would otherwise be the crypto volume leaders.
      // Take a slice of each market so stocks, gold and oil are in the opening list.
      if (!q && !market) {
        const per = Math.max(1, Math.ceil(limit / 6));
        const rows = await sql<SymbolRow[]>`
          WITH ranked AS (
            SELECT id, ticker, name, exchange, asset_class, timezone, price_precision,
              CASE
                WHEN asset_class IN ('stock', 'etf') THEN 0
                WHEN asset_class = 'commodity' THEN 1
                WHEN asset_class = 'index' THEN 2
                WHEN asset_class = 'forex' THEN 3
                WHEN asset_class = 'crypto' THEN 4
                ELSE 5
              END AS bucket,
              row_number() OVER (
                PARTITION BY CASE
                  WHEN asset_class IN ('stock', 'etf') THEN 0
                  WHEN asset_class = 'commodity' THEN 1
                  WHEN asset_class = 'index' THEN 2
                  WHEN asset_class = 'forex' THEN 3
                  WHEN asset_class = 'crypto' THEN 4
                  ELSE 5
                END
                ORDER BY (tier IS NOT NULL) DESC,
                  CASE
                    WHEN asset_class IN ('stock', 'etf')
                      AND exchange IN ('NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'BATS') THEN 0
                    ELSE 1
                  END,
                  volume_rank NULLS LAST, ticker
              ) AS rn
            FROM market.symbols
            WHERE (${ex}::text IS NULL OR exchange = ${ex})
          )
          SELECT id, ticker, name, exchange, asset_class, timezone, price_precision
          FROM ranked
          WHERE rn <= ${per}
          ORDER BY rn, bucket, ticker
          LIMIT ${limit}`;
        return rows.map(toInfo);
      }
      const rows = await sql<SymbolRow[]>`
        SELECT id, ticker, name, exchange, asset_class, timezone, price_precision
        FROM market.symbols
        WHERE (ticker ILIKE ${pattern} OR name ILIKE ${pattern} OR base ILIKE ${pattern})
          AND (${ex}::text IS NULL OR exchange = ${ex})
          AND (
            ${mkt}::text IS NULL
            OR (${mkt} = 'perp' AND asset_class = 'futures')
            OR (${mkt} = 'spot' AND asset_class = 'crypto')
            OR (${mkt} = 'stock' AND asset_class IN ('stock', 'etf'))
            OR (${mkt} = 'forex' AND asset_class = 'forex')
            OR (${mkt} = 'index' AND asset_class = 'index')
            OR (${mkt} = 'commodity' AND asset_class = 'commodity')
          )
        ORDER BY (upper(split_part(ticker, ':', 2)) = upper(${q})) DESC,
                 (split_part(ticker, ':', 2) ILIKE ${`${q}%`}) DESC,
                 (upper(split_part(ticker, ':', 2)) = upper(${q}) AND exchange = 'DUKASCOPY') DESC,
                 (asset_class IN ('stock', 'etf', 'forex', 'index', 'commodity')) DESC,
                 (tier IS NOT NULL) DESC, volume_rank NULLS LAST, ticker
        LIMIT ${limit}`;
      return rows.map(toInfo);
    },

    async bars({ ticker, interval, to, limit }, nowSeconds) {
      const [sym] = await sql<{ id: number; asset_class: string }[]>`
        SELECT id, asset_class FROM market.symbols WHERE ticker = ${ticker}`;
      if (!sym) return null;
      const q = barsSql(interval);
      // q.table is one of two constants from barsSql, never user input.
      const [range] = await sql.unsafe<{ min: string | null }[]>(
        `SELECT extract(epoch FROM min(ts))::bigint AS min FROM ${q.table} WHERE symbol_id = $1`,
        [sym.id],
      );
      const first = range?.min == null ? null : Number(range.min);
      // Never past the running bar: densifying would invent flat bars in the future.
      const end = nowSeconds + q.stepSeconds;
      const upper = Math.min(to ?? end, end);
      if (first == null || upper <= first) {
        return { ticker, interval, bars: [], noMoreData: true };
      }
      const session =
        sym.asset_class === 'stock' ||
        sym.asset_class === 'etf' ||
        sym.asset_class === 'forex' ||
        sym.asset_class === 'index' ||
        sym.asset_class === 'commodity';
      // 1s bars are trade-built (no row for a quiet second): page by time window and fill.
      // Spot metals and oil get theirs up to an hour late: real bars only, ending at the last one.
      if (interval === '1s' && !session) {
        const page = await secondsPage(sql, sym.id, first, upper, limit);
        return { ticker, interval, ...page };
      }
      // Fixed-step crypto intervals (1m…12h, 1D): fill quiet slots so downtime / illiquid
      // holes don't chart as false gaps. Session markets (stocks, ETFs, forex, indices,
      // commodity futures) are closed overnight and on weekends, so their missing slots stay empty.
      const step = session
        ? null
        : densifyStep(interval, intervalSeconds(interval) ?? q.stepSeconds);
      if (step != null) {
        const page = await continuousPage(sql, sym.id, interval, first, upper, limit, step);
        return { ticker, interval, ...page };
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
      const rows = await sql<
        { ticker: string; open: number; close: number; time: string; price_precision: number }[]
      >`
        SELECT s.ticker, s.price_precision, d.open, d.close, extract(epoch FROM d.ts)::bigint AS time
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
        pricePrecision: r.price_precision,
      }));
    },

    async screener(query) {
      const { text, params } = screenerSql(query);
      const rows = await sql.unsafe<Record<string, unknown>[]>(text, params);
      return {
        total: Number(rows[0]?.total ?? 0),
        rows: rows.map((r) => ({
          ticker: String(r.ticker),
          exchange: String(r.exchange),
          name: String(r.name),
          base: String(r.base),
          quote: String(r.quote),
          assetClass: String(r.asset_class) as ScreenerRow['assetClass'],
          pricePrecision: Number(r.price_precision),
          rank: num(r.volume_rank),
          market: r.perp ? 'perp' : 'spot',
          fundingRate: num(r.funding_rate),
          price: Number(r.price),
          changePct: Number(r.change_pct),
          changeWeekPct: num(r.change_week),
          changeMonthPct: num(r.change_month),
          change3MPct: num(r.change_3m),
          changeYtdPct: num(r.change_ytd),
          changeYearPct: num(r.change_year),
          relVolume: num(r.rel_volume),
          high: Number(r.high),
          low: Number(r.low),
          volume: Number(r.volume),
          quoteVolume: Number(r.quote_volume),
          updatedAt: Number(r.updated_at),
        })),
      };
    },

    async depth(ticker) {
      const [s] = await sql<{ exchange: string; base: string; quote: string; perp: boolean }[]>`
        SELECT exchange, base, quote, asset_class = 'futures' AS perp
        FROM market.symbols WHERE ticker = ${ticker} AND tier IS NOT NULL`;
      return s ? ((await depthSource({ ticker, ...s })) ?? null) : null;
    },

    async exchanges() {
      const rows = await sql<{ exchange: string; n: string }[]>`
        SELECT exchange, count(*) AS n FROM market.symbols
        WHERE tier IS NOT NULL GROUP BY exchange ORDER BY count(*) DESC, exchange`;
      return rows.map((r) => ({ id: r.exchange, symbols: Number(r.n) }));
    },

    async overview(ticker) {
      const periods = PerformancePeriod.options;
      // Period subqueries are constants from PERIOD_SQL; the ticker is a parameter.
      const [r] = await sql.unsafe<Record<string, unknown>[]>(
        `SELECT s.ticker, s.name, s.exchange, s.base, s.quote, s.price_precision, s.tier, s.volume_rank,
                s.asset_class = 'futures' AS perp, st.funding_rate,
                extract(epoch FROM st.next_funding_at)::bigint AS next_funding,
                st.price, st.change_pct_24h, st.high_24h, st.low_24h, st.volume_24h, st.quote_volume_24h,
                extract(epoch FROM st.updated_at)::bigint AS updated_at,
                coalesce(st.price, (SELECT close FROM market.bars_1d WHERE symbol_id = s.id ORDER BY ts DESC LIMIT 1)) AS last,
                ${periods.map((k, i) => `${PERIOD_SQL[k]} AS p${i}`).join(',\n                ')},
                y.high52, y.low52, a.ath, extract(epoch FROM a.first_ts)::bigint AS first_ts
         FROM market.symbols s
         LEFT JOIN market.symbol_stats st ON st.symbol_id = s.id
         LEFT JOIN LATERAL (
           SELECT max(high) AS high52, min(low) AS low52 FROM market.bars_1d
           WHERE symbol_id = s.id AND ts > now() - INTERVAL '52 weeks'
         ) y ON true
         LEFT JOIN LATERAL (
           SELECT max(high) AS ath, min(ts) AS first_ts FROM market.bars_1d WHERE symbol_id = s.id
         ) a ON true
         WHERE s.ticker = $1`,
        [ticker],
      );
      if (!r) return null;
      const last = num(r.last);
      return {
        ticker: String(r.ticker),
        name: String(r.name),
        exchange: String(r.exchange),
        base: String(r.base),
        quote: String(r.quote),
        pricePrecision: Number(r.price_precision),
        tracked: r.tier != null,
        market: r.perp ? 'perp' : 'spot',
        funding:
          r.funding_rate == null
            ? null
            : { rate: Number(r.funding_rate), nextTime: num(r.next_funding) },
        rank: num(r.volume_rank),
        stats:
          r.price == null
            ? null
            : {
                price: Number(r.price),
                changePct: Number(r.change_pct_24h),
                high: Number(r.high_24h),
                low: Number(r.low_24h),
                volume: Number(r.volume_24h),
                quoteVolume: Number(r.quote_volume_24h),
                updatedAt: Number(r.updated_at),
              },
        performance: Object.fromEntries(
          periods.map((k, i) => [k, pct(last, num(r[`p${i}`]))]),
        ) as SymbolOverview['performance'],
        high52w: num(r.high52),
        low52w: num(r.low52),
        allTimeHigh: num(r.ath),
        historyStart: num(r.first_ts),
      };
    },
  };
}
