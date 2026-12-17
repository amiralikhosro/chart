import { randomBytes } from 'node:crypto';
import { and, count, desc, eq, gt, sql } from 'drizzle-orm';
import type { Alert, AlertEvent, CreateAlert } from '@repo/types';
import type { Db } from '../db/client';
import { alert, alertEvent } from '../db/schema';

export const MAX_ALERTS_PER_USER = 200;
/** Script alerts run user code on every bar close; far fewer of those per user. */
export const MAX_SCRIPT_ALERTS_PER_USER = 20;

export type AlertPatch = Partial<
  Pick<Alert, 'condition' | 'price' | 'frequency' | 'message' | 'webhookUrl'> & {
    status: 'active' | 'paused';
  }
>;

export interface AlertRepo {
  list(userId: string): Promise<Alert[]>;
  /** Null when the user is at MAX_ALERTS_PER_USER. */
  create(userId: string, input: CreateAlert): Promise<(Alert & { webhookSecret: string }) | null>;
  update(userId: string, id: string, patch: AlertPatch): Promise<Alert | null>;
  remove(userId: string, id: string): Promise<boolean>;
  /** The script of a script alert (null: another kind, or not this user's). */
  script(userId: string, id: string): Promise<{ source: string; alertIndex: number } | null>;
  events(userId: string, sinceIso: string | undefined, limit: number): Promise<AlertEvent[]>;
}

type Row = typeof alert.$inferSelect;

const toAlert = (r: Row, lastWebhook: Alert['lastWebhook'] = null): Alert => ({
  id: r.id,
  kind: r.kind,
  ticker: r.ticker,
  condition: r.condition,
  price: r.price,
  interval: (r.interval as Alert['interval']) ?? null,
  scriptName: r.scriptName,
  alertIndex: r.alertIndex,
  line: r.line ?? null,
  drawingId: r.drawingId,
  frequency: r.frequency,
  message: r.message,
  webhookUrl: r.webhookUrl,
  status: r.status,
  error: r.error,
  lastWebhook,
  lastTriggeredAt: r.lastTriggeredAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});

export function createAlertRepo(db: Db): AlertRepo {
  /** Tells services/alerts to reload this user's alerts. */
  const notify = (userId: string) => db.execute(sql`SELECT pg_notify('alerts_changed', ${userId})`);
  const mine = (userId: string, id: string) => and(eq(alert.userId, userId), eq(alert.id, id));

  return {
    async list(userId) {
      const rows = await db
        .select()
        .from(alert)
        .where(eq(alert.userId, userId))
        .orderBy(desc(alert.createdAt));
      if (!rows.some((r) => r.webhookUrl)) return rows.map((r) => toAlert(r));
      const last = await db
        .selectDistinctOn([alertEvent.alertId], {
          alertId: alertEvent.alertId,
          status: alertEvent.webhookStatus,
          at: alertEvent.firedAt,
        })
        .from(alertEvent)
        .where(eq(alertEvent.userId, userId))
        .orderBy(alertEvent.alertId, desc(alertEvent.firedAt));
      const byAlert = new Map(last.map((e) => [e.alertId, e]));
      return rows.map((r) => {
        const e = r.webhookUrl ? byAlert.get(r.id) : undefined;
        return toAlert(r, e ? { status: e.status, at: e.at.toISOString() } : null);
      });
    },

    async create(userId, input) {
      const row = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'alerts:' + userId}))`);
        const [{ n }] = (await tx
          .select({ n: count() })
          .from(alert)
          .where(eq(alert.userId, userId))) as [{ n: number }];
        if (n >= MAX_ALERTS_PER_USER) return null;
        if (input.kind === 'script') {
          const [{ k }] = (await tx
            .select({ k: count() })
            .from(alert)
            .where(and(eq(alert.userId, userId), eq(alert.kind, 'script')))) as [{ k: number }];
          if (k >= MAX_SCRIPT_ALERTS_PER_USER) return null;
        }
        const common = {
          userId,
          kind: input.kind,
          ticker: input.ticker,
          frequency: input.frequency,
          message: input.message,
          webhookUrl: input.webhookUrl,
          webhookSecret: randomBytes(24).toString('hex'),
        };
        const [r] = await tx
          .insert(alert)
          .values(
            input.kind === 'script'
              ? {
                  ...common,
                  interval: input.interval,
                  scriptName: input.name,
                  scriptSource: input.source,
                  scriptInputs: input.inputs,
                  alertIndex: input.alertIndex,
                }
              : input.kind === 'drawing'
                ? {
                    ...common,
                    condition: input.condition,
                    line: input.line,
                    drawingId: input.drawingId,
                  }
                : { ...common, condition: input.condition, price: input.price },
          )
          .returning();
        return r!;
      });
      if (!row) return null;
      await notify(userId);
      return { ...toAlert(row), webhookSecret: row.webhookSecret };
    },

    async update(userId, id, patch) {
      // Editing re-arms a triggered alert unless the caller pauses it.
      const status = patch.status ?? (Object.keys(patch).length ? 'active' : undefined);
      const [row] = await db
        .update(alert)
        .set({
          ...patch,
          ...(status ? { status } : {}),
          ...(status === 'active' ? { armedAt: new Date(), error: null } : {}),
        })
        .where(mine(userId, id))
        .returning();
      if (!row) return null;
      await notify(userId);
      return toAlert(row);
    },

    async script(userId, id) {
      const [r] = await db
        .select({ source: alert.scriptSource, alertIndex: alert.alertIndex })
        .from(alert)
        .where(mine(userId, id));
      return r?.source != null && r.alertIndex != null
        ? { source: r.source, alertIndex: r.alertIndex }
        : null;
    },

    async remove(userId, id) {
      const rows = await db.delete(alert).where(mine(userId, id)).returning({ id: alert.id });
      if (rows.length) await notify(userId);
      return rows.length > 0;
    },

    async events(userId, sinceIso, limit) {
      const where = sinceIso
        ? and(eq(alertEvent.userId, userId), gt(alertEvent.firedAt, new Date(sinceIso)))
        : eq(alertEvent.userId, userId);
      const rows = await db
        .select()
        .from(alertEvent)
        .where(where)
        .orderBy(desc(alertEvent.firedAt))
        .limit(limit);
      return rows.map((r) => ({
        id: r.id,
        alertId: r.alertId,
        ticker: r.ticker,
        condition: r.condition,
        level: r.level,
        price: r.price,
        message: r.message,
        firedAt: r.firedAt.toISOString(),
      }));
    },
  };
}
