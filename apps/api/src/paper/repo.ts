import { and, count, desc, eq, ne, sql } from 'drizzle-orm';
import type {
  ModifyOrder,
  PaperAccount,
  PaperFill,
  PaperOrder,
  PaperPosition,
  PaperState,
} from '@repo/types';
import type { PlaceOrder as PlaceOrderSchema } from '@repo/types';
import type { Db } from '../db/client';
import { bracketError } from './bracket';
import { paperAccount, paperFill, paperOrder, paperPosition } from '../db/schema';

export const MAX_OPEN_ORDERS = 100;
export const DEFAULT_BALANCE = 100_000;
const HISTORY = 100;

type PlaceInput = ReturnType<typeof PlaceOrderSchema.parse>;

export type PlaceResult = { order: PaperOrder } | { error: string };
export type ModifyResult = PaperOrder | 'not_found' | 'not_open' | 'invalid' | 'bracket';

export interface PaperRepo {
  /** The user's account (created with the default balance on first use) and everything in it. */
  state(userId: string): Promise<PaperState>;
  place(userId: string, input: PlaceInput): Promise<PlaceResult>;
  /** `lastPrice` looks up the market price of the order's symbol. */
  modify(
    userId: string,
    orderId: string,
    patch: ModifyOrder,
    lastPrice: (ticker: string) => Promise<number | null>,
  ): Promise<ModifyResult>;
  cancel(userId: string, orderId: string): Promise<boolean>;
  /** Market reduce-only order for the whole position; null when there is none. */
  closePosition(userId: string, ticker: string): Promise<PaperOrder | null>;
  reset(userId: string, balance: number): Promise<PaperState>;
}

type OrderRow = typeof paperOrder.$inferSelect;

export const toOrder = (r: OrderRow): PaperOrder => ({
  id: r.id,
  ticker: r.ticker,
  side: r.side,
  type: r.type,
  qty: r.qty,
  limitPrice: r.limitPrice,
  stopPrice: r.stopPrice,
  takeProfit: r.takeProfit,
  stopLoss: r.stopLoss,
  reduceOnly: r.reduceOnly,
  parentId: r.parentId,
  ocoGroup: r.ocoGroup,
  status: r.status,
  filledQty: r.filledQty,
  filledPrice: r.filledPrice,
  reason: r.reason,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const toAccount = (r: typeof paperAccount.$inferSelect): PaperAccount => ({
  id: r.id,
  currency: r.currency,
  balance: r.balance,
  initialBalance: r.initialBalance,
  feeRate: r.feeRate,
  createdAt: r.createdAt.toISOString(),
});

const toPosition = (r: typeof paperPosition.$inferSelect): PaperPosition => ({
  ticker: r.ticker,
  qty: r.qty,
  avgPrice: r.avgPrice,
  openedAt: r.openedAt.toISOString(),
});

const toFill = (r: typeof paperFill.$inferSelect): PaperFill => ({
  id: r.id,
  orderId: r.orderId,
  ticker: r.ticker,
  side: r.side,
  qty: r.qty,
  price: r.price,
  fee: r.fee,
  realizedPnl: r.realizedPnl,
  createdAt: r.createdAt.toISOString(),
});

export function createPaperRepo(db: Db): PaperRepo {
  /** Tells services/broker to reload this account's open orders. */
  const notify = (accountId: string) =>
    db.execute(sql`SELECT pg_notify('paper_changed', ${accountId})`);

  async function account(userId: string) {
    await db
      .insert(paperAccount)
      .values({ userId, balance: DEFAULT_BALANCE, initialBalance: DEFAULT_BALANCE })
      .onConflictDoNothing({ target: paperAccount.userId });
    const [row] = await db.select().from(paperAccount).where(eq(paperAccount.userId, userId));
    return row!;
  }

  async function state(userId: string): Promise<PaperState> {
    const acc = await account(userId);
    const [positions, open, history, fills] = await Promise.all([
      db.select().from(paperPosition).where(eq(paperPosition.accountId, acc.id)),
      db
        .select()
        .from(paperOrder)
        .where(and(eq(paperOrder.accountId, acc.id), eq(paperOrder.status, 'open')))
        .orderBy(desc(paperOrder.createdAt)),
      db
        .select()
        .from(paperOrder)
        .where(and(eq(paperOrder.accountId, acc.id), ne(paperOrder.status, 'open')))
        .orderBy(desc(paperOrder.updatedAt))
        .limit(HISTORY),
      db
        .select()
        .from(paperFill)
        .where(eq(paperFill.accountId, acc.id))
        .orderBy(desc(paperFill.createdAt))
        .limit(HISTORY),
    ]);
    return {
      account: toAccount(acc),
      positions: positions.map(toPosition).sort((a, b) => a.ticker.localeCompare(b.ticker)),
      openOrders: open.map(toOrder),
      orderHistory: history.map(toOrder),
      fills: fills.map(toFill),
    };
  }

  const mine = async (userId: string, orderId: string) => {
    const acc = await account(userId);
    const [row] = await db
      .select()
      .from(paperOrder)
      .where(and(eq(paperOrder.id, orderId), eq(paperOrder.accountId, acc.id)));
    return { acc, row };
  };

  return {
    state,

    async place(userId, input) {
      const acc = await account(userId);
      // Serialized per account so parallel orders can't slip past the cap.
      return db.transaction(async (db) => {
        await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'paper:' + acc.id}))`);
        const [{ n }] = (await db
          .select({ n: count() })
          .from(paperOrder)
          .where(and(eq(paperOrder.accountId, acc.id), eq(paperOrder.status, 'open')))) as [
          { n: number },
        ];
        if (n >= MAX_OPEN_ORDERS) return { error: `At most ${MAX_OPEN_ORDERS} open orders` };
        const [row] = await db
          .insert(paperOrder)
          .values({
            accountId: acc.id,
            ticker: input.ticker,
            side: input.side,
            type: input.type,
            qty: input.qty,
            limitPrice: input.type === 'limit' ? input.limitPrice! : null,
            stopPrice: input.type === 'stop' ? input.stopPrice! : null,
            takeProfit: input.takeProfit ?? null,
            stopLoss: input.stopLoss ?? null,
            reduceOnly: input.reduceOnly,
          })
          .returning();
        await db.execute(sql`SELECT pg_notify('paper_changed', ${acc.id})`);
        return { order: toOrder(row!) };
      });
    },

    async modify(userId, orderId, patch, lastPrice) {
      const { acc, row } = await mine(userId, orderId);
      if (!row) return 'not_found';
      if (row.status !== 'open') return 'not_open';
      if (
        (patch.limitPrice !== undefined && row.type !== 'limit') ||
        (patch.stopPrice !== undefined && row.type !== 'stop')
      )
        return 'invalid';
      if (
        (row.takeProfit != null || row.stopLoss != null) &&
        bracketError({ ...row, ...patch }, await lastPrice(row.ticker))
      )
        return 'bracket';
      const [updated] = await db
        .update(paperOrder)
        .set({ ...patch, updatedAt: new Date() })
        // Guarded: the broker may fill it concurrently.
        .where(and(eq(paperOrder.id, orderId), eq(paperOrder.status, 'open')))
        .returning();
      if (!updated) return 'not_open';
      await notify(acc.id);
      return toOrder(updated);
    },

    async cancel(userId, orderId) {
      const acc = await account(userId);
      const rows = await db
        .update(paperOrder)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(
          and(
            eq(paperOrder.id, orderId),
            eq(paperOrder.accountId, acc.id),
            eq(paperOrder.status, 'open'),
          ),
        )
        .returning({ id: paperOrder.id });
      if (rows.length) await notify(acc.id);
      return rows.length > 0;
    },

    async closePosition(userId, ticker) {
      const acc = await account(userId);
      const [pos] = await db
        .select()
        .from(paperPosition)
        .where(and(eq(paperPosition.accountId, acc.id), eq(paperPosition.ticker, ticker)));
      if (!pos || pos.qty === 0) return null;
      const [row] = await db
        .insert(paperOrder)
        .values({
          accountId: acc.id,
          ticker,
          side: pos.qty > 0 ? 'sell' : 'buy',
          type: 'market',
          qty: Math.abs(pos.qty),
          reduceOnly: true,
        })
        .returning();
      await notify(acc.id);
      return toOrder(row!);
    },

    async reset(userId, balance) {
      const acc = await account(userId);
      await db.transaction(async (tx) => {
        // Wait for running fills (they lock order, then account), then keep new ones out:
        // brackets a fill adds would otherwise survive the reset.
        await tx
          .select({ id: paperOrder.id })
          .from(paperOrder)
          .where(and(eq(paperOrder.accountId, acc.id), eq(paperOrder.status, 'open')))
          .for('update');
        await tx
          .select({ id: paperAccount.id })
          .from(paperAccount)
          .where(eq(paperAccount.id, acc.id))
          .for('update');
        await tx.delete(paperFill).where(eq(paperFill.accountId, acc.id));
        await tx.delete(paperOrder).where(eq(paperOrder.accountId, acc.id));
        await tx.delete(paperPosition).where(eq(paperPosition.accountId, acc.id));
        await tx
          .update(paperAccount)
          .set({ balance, initialBalance: balance })
          .where(eq(paperAccount.id, acc.id));
      });
      await notify(acc.id);
      return state(userId);
    },
  };
}
