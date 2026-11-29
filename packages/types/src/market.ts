import { z } from 'zod';
import { Bar, Interval } from './core';

export const BarsQuery = z.object({
  ticker: z.string().min(1),
  interval: Interval,
  /** Exclusive upper bound (UNIX seconds): the open time of the oldest bar already loaded. */
  to: z.coerce.number().int().positive().optional(),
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
