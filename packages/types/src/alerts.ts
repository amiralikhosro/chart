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

export const CreateAlert = z.object({
  ticker: z.string().regex(/^[A-Z0-9_]+:[A-Z0-9._-]+$/),
  condition: AlertCondition,
  price: z.number().finite().positive(),
  frequency: AlertFrequency.default('once'),
  message: z.string().trim().max(280).default(''),
  webhookUrl: WebhookUrl.nullable().default(null),
});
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
  ticker: z.string(),
  condition: AlertCondition,
  price: z.number(),
  frequency: AlertFrequency,
  message: z.string(),
  webhookUrl: z.string().nullable(),
  status: AlertStatus,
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
  condition: AlertCondition,
  level: z.number(),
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
