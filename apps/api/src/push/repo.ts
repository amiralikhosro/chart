import { and, count, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { pushSubscription } from '../db/schema';

/** Browsers/devices per user that can receive alert pushes. */
export const MAX_PUSH_SUBSCRIPTIONS = 20;

export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string;
}

export interface PushRepo {
  /** Saves (or moves to this user) a browser's subscription; false at the per-user cap. */
  save(userId: string, s: PushSubscriptionInput): Promise<boolean>;
  remove(userId: string, endpoint: string): Promise<boolean>;
  count(userId: string): Promise<number>;
}

export function createPushRepo(db: Db): PushRepo {
  return {
    async save(userId, s) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'push:' + userId}))`);
        const [{ n }] = (await tx
          .select({ n: count() })
          .from(pushSubscription)
          .where(eq(pushSubscription.userId, userId))) as [{ n: number }];
        const existing = await tx
          .select({ userId: pushSubscription.userId })
          .from(pushSubscription)
          .where(eq(pushSubscription.endpoint, s.endpoint));
        if (existing[0]?.userId !== userId && n >= MAX_PUSH_SUBSCRIPTIONS) return false;
        // An endpoint belongs to one browser profile: the last user to sign in there owns it.
        await tx
          .insert(pushSubscription)
          .values({ userId, ...s })
          .onConflictDoUpdate({
            target: pushSubscription.endpoint,
            set: { userId, p256dh: s.p256dh, auth: s.auth, userAgent: s.userAgent },
          });
        return true;
      });
    },

    async remove(userId, endpoint) {
      const rows = await db
        .delete(pushSubscription)
        .where(and(eq(pushSubscription.userId, userId), eq(pushSubscription.endpoint, endpoint)))
        .returning({ id: pushSubscription.id });
      return rows.length > 0;
    },

    async count(userId) {
      const [{ n }] = (await db
        .select({ n: count() })
        .from(pushSubscription)
        .where(eq(pushSubscription.userId, userId))) as [{ n: number }];
      return Number(n);
    },
  };
}
