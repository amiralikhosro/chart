import { eq } from 'drizzle-orm';
import type { SettingsResponse, UserSettings } from '@repo/types';
import type { Db } from '../db/client';
import { userSettings } from '../db/schema';

export interface SettingsRepo {
  get(userId: string): Promise<SettingsResponse>;
  /** Replaces the user's settings (last write wins: preferences, not documents). */
  put(userId: string, settings: UserSettings): Promise<SettingsResponse>;
}

export function createSettingsRepo(db: Db): SettingsRepo {
  return {
    async get(userId) {
      const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
      return row
        ? { settings: row.settings as UserSettings, updatedAt: row.updatedAt.toISOString() }
        : { settings: null, updatedAt: null };
    },
    async put(userId, settings) {
      const now = new Date();
      await db
        .insert(userSettings)
        .values({ userId, settings, updatedAt: now })
        .onConflictDoUpdate({ target: userSettings.userId, set: { settings, updatedAt: now } });
      return { settings, updatedAt: now.toISOString() };
    },
  };
}
