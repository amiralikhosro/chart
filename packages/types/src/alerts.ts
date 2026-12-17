import { Interval } from './core';
import { z } from 'zod';

export const AlertCondition = z.enum([
  'crossing',
  'crossing_up',
  'crossing_down',
  'greater_than',
  'less_than',
]);
export type AlertCondition = z.infer<typeof AlertCondition>;

export const AlertFrequency = z.enum(['once', 'every_time']);
export const AlertStatus = z.enum(['active', 'triggered', 'paused']);

const WebhookUrl = z
  .url({ protocol: /^https?$/ })
  .max(2048)
  .refine((u) => !/[\s]/.test(u), 'Invalid URL');

export const AlertKind = z.enum(['price', 'script', 'drawing']);
export type AlertKind = z.infer<typeof AlertKind>;

const common = {
  ticker: z.string().regex(/^[A-Z0-9_]+:[A-Z0-9._-]+$/),
  frequency: AlertFrequency.default('once'),
  message: z.string().trim().max(280).default(''),
  webhookUrl: WebhookUrl.nullable().default(null),
};

/** Price level alert (evaluated on every live tick, wick-aware). */
export const CreatePriceAlert = z.object({
  kind: z.literal('price').default('price'),
  ...common,
  condition: AlertCondition,
  price: z.number().finite().positive(),
});

/**
 * Indicator/script alert: one `alert(...)` condition of a ChartScript, evaluated on each
 * closed bar of `interval` by the alerts service (whether or not a browser is open).
 * `every_time` fires at most once per bar.
 */
export const CreateScriptAlert = z.object({
  kind: z.literal('script'),
  ...common,
  interval: Interval,
  name: z.string().trim().min(1).max(80),
  source: z.string().min(1).max(20_000),
  inputs: z.array(z.number().finite()).max(32).default([]),
  alertIndex: z.number().int().min(0).max(15),
});

/**
 * A straight line through two (time, price) points, as drawn on the chart. The alert level
 * at time t is the line's price at t; `extend` says where it continues past its points
 * (a trend segment is only live between t1 and t2). Points are ordered: t1 < t2.
 */
export const AlertLine = z
  .object({
    t1: z.number().int(),
    p1: z.number().finite().positive(),
    t2: z.number().int(),
    p2: z.number().finite().positive(),
    extend: z.enum(['none', 'left', 'right', 'both']),
  })
  .refine((l) => l.t1 < l.t2, 'The line needs two points in time order');
export type AlertLine = z.infer<typeof AlertLine>;

/** Price at time `t` on the line, or null where the line doesn't reach. */
export function lineLevelAt(l: AlertLine, t: number): number | null {
  if (t < l.t1 && l.extend !== 'left' && l.extend !== 'both') return null;
  if (t > l.t2 && l.extend !== 'right' && l.extend !== 'both') return null;
  return l.p1 + ((l.p2 - l.p1) * (t - l.t1)) / (l.t2 - l.t1);
}

/** Trend line, ray or extended line alert: price crossing a drawn line (live, wick-aware). */
export const CreateDrawingAlert = z.object({
  kind: z.literal('drawing'),
  ...common,
  condition: AlertCondition,
  line: AlertLine,
  /** The chart drawing it came from (to show the alert on it). */
  drawingId: z.string().max(64).nullable().default(null),
});

export const CreateAlert = z.union([CreateScriptAlert, CreateDrawingAlert, CreatePriceAlert]);
export type CreateAlert = z.infer<typeof CreateAlert>;

export const UpdateAlert = z
  .object({
    condition: AlertCondition.optional(),
    price: z.number().finite().positive().optional(),
    frequency: AlertFrequency.optional(),
    message: z.string().trim().max(280).optional(),
    webhookUrl: WebhookUrl.nullable().optional(),
    status: z.enum(['active', 'paused']).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const Alert = z.object({
  id: z.string(),
  kind: AlertKind,
  ticker: z.string(),
  /** Price alerts only. */
  condition: AlertCondition.nullable(),
  price: z.number().nullable(),
  /** Script alerts only. */
  interval: Interval.nullable(),
  scriptName: z.string().nullable(),
  alertIndex: z.number().int().nullable(),
  /** Drawing alerts only. */
  line: z
    .object({
      t1: z.number(),
      p1: z.number(),
      t2: z.number(),
      p2: z.number(),
      extend: z.enum(['none', 'left', 'right', 'both']),
    })
    .nullable()
    .default(null),
  drawingId: z.string().nullable().default(null),
  frequency: AlertFrequency,
  message: z.string(),
  webhookUrl: z.string().nullable(),
  status: AlertStatus,
  /** Why the server paused it (a script that no longer runs). */
  error: z.string().nullable().default(null),
  /** Its newest fire had a webhook: HTTP status, 0 not reached, null still unknown. */
  lastWebhook: z
    .object({ status: z.number().int().nullable(), at: z.string() })
    .nullable()
    .default(null),
  lastTriggeredAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Alert = z.infer<typeof Alert>;

/** Returned once on creation so the user can verify webhook signatures. */
export const CreatedAlert = Alert.extend({ webhookSecret: z.string() });

export const AlertEvent = z.object({
  id: z.string(),
  alertId: z.string(),
  ticker: z.string(),
  /** Null for script alerts. */
  condition: AlertCondition.nullable(),
  level: z.number().nullable(),
  price: z.number(),
  message: z.string(),
  firedAt: z.string(),
});
export type AlertEvent = z.infer<typeof AlertEvent>;

/** Human sentence for an alert condition. */
export function describeCondition(c: AlertCondition): string {
  return {
    crossing: 'crosses',
    crossing_up: 'crosses up',
    crossing_down: 'crosses down',
    greater_than: 'is above',
    less_than: 'is below',
  }[c];
}
