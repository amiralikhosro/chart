import { z } from 'zod';
import { AssetClass, Bar, Interval } from './core';

/** `EXCHANGE:SYMBOL`. */
export const Ticker = z
  .string()
  .max(40)
  .regex(/^[A-Z0-9_]+:[A-Z0-9._-]+$/);

export const BarsQuery = z.object({
  ticker: Ticker,
  interval: Interval,
  /** Exclusive upper bound (UNIX seconds): the open time of the oldest bar already loaded. */
  to: z.coerce.number().int().positive().max(253_402_300_799).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
});
export type BarsQuery = z.infer<typeof BarsQuery>;

export const BarsResponse = z.object({
  ticker: z.string(),
  interval: Interval,
  bars: z.array(Bar),
  /** True when the returned page reaches the start of stored history. */
  noMoreData: z.boolean(),
});
export type BarsResponse = z.infer<typeof BarsResponse>;

export const Quote = z.object({
  ticker: z.string(),
  price: z.number(),
  /** Open of the current UTC day. */
  dayOpen: z.number(),
  changePct: z.number(),
  time: z.number().int(),
  pricePrecision: z.number().int().optional(),
});
export type Quote = z.infer<typeof Quote>;

/** Live bar update pushed by the gateway (forwarded verbatim from ingest). */
export const BarUpdate = z.object({
  op: z.literal('bar'),
  ticker: z.string(),
  interval: Interval,
  closed: z.boolean(),
  bar: Bar,
});
export type BarUpdate = z.infer<typeof BarUpdate>;

// ------------------------------------------------------------------ screener

export const ScreenerSort = z.enum([
  'name',
  'price',
  'change',
  'changeWeek',
  'changeMonth',
  'change3M',
  'changeYtd',
  'changeYear',
  'volume',
  'relVolume',
  'range',
  'funding',
]);
export type ScreenerSort = z.infer<typeof ScreenerSort>;

const optNum = z.coerce.number().finite().optional();

export const ScreenerQuery = z.object({
  /** Substring of the ticker or name. */
  q: z.string().trim().max(32).default(''),
  /** Only this exchange (e.g. `LBANK`); all when omitted. */
  exchange: z
    .string()
    .regex(/^[A-Z0-9_]{2,20}$/)
    .optional(),
  minPrice: optNum,
  maxPrice: optNum,
  /** 24h change bounds, percent. */
  minChange: optNum,
  maxChange: optNum,
  /** Minimum 24h quote volume (USDT). */
  minVolume: optNum,
  /** Spot pairs, perpetuals, stocks (and ETFs), forex, indices, or commodities; all when omitted. */
  market: z.enum(['spot', 'perp', 'stock', 'forex', 'index', 'commodity']).optional(),
  /** Minimum relative volume (24h vs the 30-day daily average). */
  minRelVolume: optNum,
  sort: ScreenerSort.default('volume'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});
export type ScreenerQuery = z.infer<typeof ScreenerQuery>;

export const ScreenerRow = z.object({
  ticker: z.string(),
  exchange: z.string(),
  name: z.string(),
  base: z.string(),
  quote: z.string(),
  assetClass: AssetClass,
  pricePrecision: z.number().int(),
  /** Rank by 24h quote volume when ingest last started (1 = most traded). */
  rank: z.number().int().nullable(),
  market: z.enum(['spot', 'perp']),
  /** Perpetuals: the current funding rate per interval (0.0001 = 0.01%), when known. */
  fundingRate: z.number().nullable(),
  price: z.number(),
  changePct: z.number(),
  /** Change vs the daily close 7 / 30 days ago, percent; null without that history. */
  changeWeekPct: z.number().nullable(),
  changeMonthPct: z.number().nullable(),
  /** Change vs 3 months ago, since the end of last year, and vs a year ago, percent. */
  change3MPct: z.number().nullable(),
  changeYtdPct: z.number().nullable(),
  changeYearPct: z.number().nullable(),
  /** 24h base volume over the average daily volume of the previous 30 days. */
  relVolume: z.number().nullable(),
  high: z.number(),
  low: z.number(),
  /** 24h volume in the base asset and in the quote asset (USDT). */
  volume: z.number(),
  quoteVolume: z.number(),
  updatedAt: z.number().int(),
});
export type ScreenerRow = z.infer<typeof ScreenerRow>;

export const ScreenerResponse = z.object({
  rows: z.array(ScreenerRow),
  /** Rows matching the filters (for paging). */
  total: z.number().int(),
});
export type ScreenerResponse = z.infer<typeof ScreenerResponse>;

export const ExchangeInfo = z.object({
  id: z.string(),
  /** Tracked (live) symbols. */
  symbols: z.number().int(),
});
export type ExchangeInfo = z.infer<typeof ExchangeInfo>;

// ------------------------------------------------------------------ symbol overview

export const PerformancePeriod = z.enum(['1W', '1M', '3M', '6M', 'YTD', '1Y']);
export type PerformancePeriod = z.infer<typeof PerformancePeriod>;

export const SymbolOverview = z.object({
  ticker: z.string(),
  name: z.string(),
  exchange: z.string(),
  base: z.string(),
  quote: z.string(),
  pricePrecision: z.number().int(),
  tracked: z.boolean(),
  market: z.enum(['spot', 'perp']),
  /** Perpetuals: funding rate per interval and the next funding time (UNIX s), when known. */
  funding: z.object({ rate: z.number(), nextTime: z.number().int().nullable() }).nullable(),
  rank: z.number().int().nullable(),
  /** Live 24h stats; null before ingest has written any. */
  stats: ScreenerRow.pick({
    price: true,
    changePct: true,
    high: true,
    low: true,
    volume: true,
    quoteVolume: true,
    updatedAt: true,
  }).nullable(),
  /** Percent change of the price vs the daily close at the start of each period. */
  performance: z.record(PerformancePeriod, z.number().nullable()),
  high52w: z.number().nullable(),
  low52w: z.number().nullable(),
  allTimeHigh: z.number().nullable(),
  /** First stored daily bar (UNIX seconds). */
  historyStart: z.number().int().nullable(),
});
export type SymbolOverview = z.infer<typeof SymbolOverview>;

// ------------------------------------------------------------------ order book

export const DepthResponse = z.object({
  ticker: z.string(),
  /** [price, size], best first. */
  bids: z.array(z.tuple([z.number(), z.number()])),
  asks: z.array(z.tuple([z.number(), z.number()])),
  /** Fetched at (UNIX ms). */
  time: z.number(),
});
export type DepthResponse = z.infer<typeof DepthResponse>;
