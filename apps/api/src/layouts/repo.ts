import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { Layout, LayoutState, LayoutSummary } from '@repo/types';
import type { Db } from '../db/client';
import { layout } from '../db/schema';

/** Per-user cap: each layout can be up to 512 KiB and the list is not paginated. */
export const MAX_LAYOUTS_PER_USER = 100;

export type UpdateResult = { ok: Layout } | { conflict: Layout } | null;

export interface LayoutRepo {
  list(userId: string): Promise<LayoutSummary[]>;
  get(userId: string, id: string): Promise<Layout | null>;
  /** Returns null when the user is at MAX_LAYOUTS_PER_USER. */
  create(userId: string, name: string, state: LayoutState): Promise<Layout | null>;
  /** Applies only if `version` is current; otherwise returns the current row as a conflict. */
  update(
    userId: string,
    id: string,
    patch: { name?: string | undefined; state?: LayoutState | undefined; version: number },
  ): Promise<UpdateResult>;
  remove(userId: string, id: string): Promise<boolean>;
  /** Creates the first layout iff the user has none — safe against concurrent tabs. */
  bootstrap(
    userId: string,
    name: string,
    state: LayoutState,
  ): Promise<{ created: boolean; layouts: LayoutSummary[] }>;
}

type Row = typeof layout.$inferSelect;

const summary = (r: Pick<Row, 'id' | 'name' | 'version' | 'updatedAt'>): LayoutSummary => ({
  id: r.id,
  name: r.name,
  version: r.version,
  updatedAt: r.updatedAt.toISOString(),
});
const full = (r: Row): Layout => ({ ...summary(r), state: r.state as LayoutState });

export function createLayoutRepo(db: Db): LayoutRepo {
  const mine = (userId: string, id: string) => and(eq(layout.userId, userId), eq(layout.id, id));
  const list = async (userId: string) =>
    (
      await db
        // Not `state`: up to megabytes per layout, and lists don't show it.
        .select({
          id: layout.id,
          name: layout.name,
          version: layout.version,
          updatedAt: layout.updatedAt,
        })
        .from(layout)
        .where(eq(layout.userId, userId))
        .orderBy(desc(layout.updatedAt))
    ).map(summary);

  return {
    list,

    async get(userId, id) {
      const [row] = await db.select().from(layout).where(mine(userId, id));
      return row ? full(row) : null;
    },

    async create(userId, name, state) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
        const [{ n }] = (await tx
          .select({ n: count() })
          .from(layout)
          .where(eq(layout.userId, userId))) as [{ n: number }];
        if (n >= MAX_LAYOUTS_PER_USER) return null;
        const [row] = await tx.insert(layout).values({ userId, name, state }).returning();
        return full(row!);
      });
    },

    async update(userId, id, { name, state, version }) {
      const [row] = await db
        .update(layout)
        .set({
          ...(name !== undefined ? { name } : {}),
          ...(state !== undefined ? { state } : {}),
          version: sql`${layout.version} + 1`,
          updatedAt: new Date(),
        })
        .where(and(mine(userId, id), eq(layout.version, version)))
        .returning();
      if (row) return { ok: full(row) };
      const current = await this.get(userId, id);
      return current ? { conflict: current } : null;
    },

    async remove(userId, id) {
      const rows = await db.delete(layout).where(mine(userId, id)).returning({ id: layout.id });
      return rows.length > 0;
    },

    async bootstrap(userId, name, state) {
      const created = await db.transaction(async (tx) => {
        // Serialize per user: two tabs signing in at once must not both import.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
        const [{ n }] = (await tx
          .select({ n: count() })
          .from(layout)
          .where(eq(layout.userId, userId))) as [{ n: number }];
        if (n > 0) return false;
        await tx.insert(layout).values({ userId, name, state });
        return true;
      });
      return { created, layouts: await list(userId) };
    },
  };
}
