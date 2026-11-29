import { and, count, desc, eq, ilike, or, sql } from 'drizzle-orm';
import type { ScriptRecord } from '@repo/types';
import type { Db } from '../db/client';
import { script, user } from '../db/schema';

export const MAX_SCRIPTS_PER_USER = 200;

type Input = {
  name: string;
  description: string;
  source: string;
  visibility: 'private' | 'public';
};

export interface ScriptRepo {
  mine(userId: string): Promise<ScriptRecord[]>;
  /** Null at the per-user cap. */
  create(userId: string, input: Input): Promise<ScriptRecord | null>;
  update(userId: string, id: string, input: Input): Promise<ScriptRecord | null>;
  remove(userId: string, id: string): Promise<boolean>;
  publicLibrary(q: string, limit: number): Promise<ScriptRecord[]>;
}

type Row = typeof script.$inferSelect;
const toRecord = (r: Row, author?: string): ScriptRecord => ({
  id: r.id,
  name: r.name,
  description: r.description,
  source: r.source,
  visibility: r.visibility,
  updatedAt: r.updatedAt.toISOString(),
  ...(author !== undefined ? { author } : {}),
});

export function createScriptRepo(db: Db): ScriptRepo {
  const mine = (userId: string, id: string) => and(eq(script.userId, userId), eq(script.id, id));
  return {
    async mine(userId) {
      const rows = await db
        .select()
        .from(script)
        .where(eq(script.userId, userId))
        .orderBy(desc(script.updatedAt));
      return rows.map((r) => toRecord(r));
    },
    async create(userId, input) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'scripts:' + userId}))`);
        const [{ n }] = (await tx
          .select({ n: count() })
          .from(script)
          .where(eq(script.userId, userId))) as [{ n: number }];
        if (n >= MAX_SCRIPTS_PER_USER) return null;
        const [r] = await tx
          .insert(script)
          .values({ userId, ...input })
          .returning();
        return toRecord(r!);
      });
    },
    async update(userId, id, input) {
      const [r] = await db
        .update(script)
        .set({ ...input, updatedAt: new Date() })
        .where(mine(userId, id))
        .returning();
      return r ? toRecord(r) : null;
    },
    async remove(userId, id) {
      return (
        (await db.delete(script).where(mine(userId, id)).returning({ id: script.id })).length > 0
      );
    },
    async publicLibrary(q, limit) {
      const pattern = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
      const rows = await db
        .select({ s: script, author: user.name })
        .from(script)
        .innerJoin(user, eq(user.id, script.userId))
        .where(
          and(
            eq(script.visibility, 'public'),
            q ? or(ilike(script.name, pattern), ilike(script.description, pattern)) : undefined,
          ),
        )
        .orderBy(desc(script.updatedAt))
        .limit(limit);
      return rows.map(({ s, author }) => toRecord(s, author));
    },
  };
}
