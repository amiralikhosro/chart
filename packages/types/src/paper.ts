import { z } from 'zod';

// Paper trading: a simulated margin account per user, filled by services/broker against
// the live 1m stream.

export const OrderSide = z.enum(['buy', 'sell']);
export type OrderSide = z.infer<typeof OrderSide>;
export const OrderType = z.enum(['market', 'limit', 'stop']);
export type OrderType = z.infer<typeof OrderType>;
export const OrderStatus = z.enum(['open', 'filled', 'cancelled', 'rejected']);
export type OrderStatus = z.infer<typeof OrderStatus>;

const price = z.number().finite().positive();

export const PlaceOrder = z
  .object({
    ticker: z.string().regex(/^[A-Z0-9_]+:[A-Z0-9._-]+$/),
    side: OrderSide,
    type: OrderType,
    /** Base-asset quantity. */
    qty: z.number().finite().positive().max(1e12),
    limitPrice: price.optional(),
    stopPrice: price.optional(),
    /** Bracket: once this order fills, a take-profit limit and/or a stop-loss stop close it (OCO). */
    takeProfit: price.optional(),
    stopLoss: price.optional(),
    /** Only ever reduces an existing position. */
    reduceOnly: z.boolean().default(false),
  })
  .superRefine((o, ctx) => {
    if (o.type === 'limit' && o.limitPrice === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['limitPrice'],
        message: 'Limit orders need a limit price',
      });
    if (o.type === 'stop' && o.stopPrice === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['stopPrice'],
        message: 'Stop orders need a stop price',
      });
    if (o.reduceOnly && (o.takeProfit !== undefined || o.stopLoss !== undefined))
      ctx.addIssue({
        code: 'custom',
        path: ['reduceOnly'],
        message: 'Reduce-only orders cannot carry a bracket',
      });
    if (o.takeProfit !== undefined && o.stopLoss !== undefined) {
      const ok = o.side === 'buy' ? o.takeProfit > o.stopLoss : o.takeProfit < o.stopLoss;
      if (!ok)
        ctx.addIssue({
          code: 'custom',
          path: ['takeProfit'],
          message:
            o.side === 'buy'
              ? 'Take profit must be above stop loss'
              : 'Take profit must be below stop loss',
        });
    }
  });
export type PlaceOrder = z.input<typeof PlaceOrder>;

export const ModifyOrder = z
  .object({ qty: z.number().finite().positive().max(1e12), limitPrice: price, stopPrice: price })
  .partial()
  .refine((m) => Object.keys(m).length > 0, 'Nothing to change');
export type ModifyOrder = z.infer<typeof ModifyOrder>;

export const PaperOrder = z.object({
  id: z.string(),
  ticker: z.string(),
  side: OrderSide,
  type: OrderType,
  qty: z.number(),
  limitPrice: z.number().nullable(),
  stopPrice: z.number().nullable(),
  takeProfit: z.number().nullable(),
  stopLoss: z.number().nullable(),
  reduceOnly: z.boolean(),
  /** Bracket children point at the order that created them; siblings share `ocoGroup`. */
  parentId: z.string().nullable(),
  ocoGroup: z.string().nullable(),
  status: OrderStatus,
  filledQty: z.number(),
  filledPrice: z.number().nullable(),
  /** Why an order was rejected or cancelled by the system. */
  reason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PaperOrder = z.infer<typeof PaperOrder>;

export const PaperPosition = z.object({
  ticker: z.string(),
  /** Signed: positive long, negative short. */
  qty: z.number(),
  avgPrice: z.number(),
  openedAt: z.string(),
});
export type PaperPosition = z.infer<typeof PaperPosition>;

export const PaperFill = z.object({
  id: z.string(),
  orderId: z.string(),
  ticker: z.string(),
  side: OrderSide,
  qty: z.number(),
  price: z.number(),
  fee: z.number(),
  realizedPnl: z.number(),
  createdAt: z.string(),
});
export type PaperFill = z.infer<typeof PaperFill>;

export const PaperAccount = z.object({
  id: z.string(),
  currency: z.string(),
  /** Cash: initial balance + realized P&L − fees. */
  balance: z.number(),
  initialBalance: z.number(),
  feeRate: z.number(),
  createdAt: z.string(),
});
export type PaperAccount = z.infer<typeof PaperAccount>;

export const PaperState = z.object({
  account: PaperAccount,
  positions: z.array(PaperPosition),
  openOrders: z.array(PaperOrder),
  /** Most recent finished orders and fills, newest first. */
  orderHistory: z.array(PaperOrder),
  fills: z.array(PaperFill),
});
export type PaperState = z.infer<typeof PaperState>;

export const ResetAccount = z.object({
  balance: z.number().finite().min(100).max(1e9).default(100_000),
});

/** Pushed on `paper:user:{userId}` by the broker and forwarded over SSE. */
export const PaperEvent = z.object({
  type: z.enum(['fill', 'cancelled', 'rejected']),
  order: PaperOrder.pick({ id: true, ticker: true, side: true, type: true, qty: true }),
  fill: PaperFill.nullable(),
  reason: z.string().nullable(),
});
export type PaperEvent = z.infer<typeof PaperEvent>;

/**
 * Used margin of a position set (1× leverage, at entry prices): new exposure is only
 * accepted while this stays within the cash balance.
 */
export const usedMargin = (positions: readonly PaperPosition[]) =>
  positions.reduce((s, p) => s + Math.abs(p.qty) * p.avgPrice, 0);
