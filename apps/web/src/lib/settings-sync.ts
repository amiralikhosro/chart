import { z } from 'zod';
import { UserSettings, type SettingsResponse } from '@repo/types';
import { API_URL } from './config';
import { useScreenerPrefs } from './screener-prefs';
import { useWorkspace } from './store';
import {
  DEFAULT_SETTINGS,
  applySettings,
  currentSettings,
  mergeOnSignIn,
  same,
  type Settings,
} from './user-settings';

const SAVE_MS = 1000;
const Response = z.object({ settings: UserSettings.nullable(), updatedAt: z.string().nullable() });

async function call(init: RequestInit = {}): Promise<SettingsResponse> {
  const res = await fetch(`${API_URL}/v1/settings`, {
    ...init,
    credentials: 'include',
    headers: init.body ? { 'content-type': 'application/json' } : {},
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} /v1/settings → ${res.status}`);
  return Response.parse(await res.json());
}

export const settingsApi = {
  get: () => call(),
  put: (settings: Settings) => call({ method: 'PUT', body: JSON.stringify({ settings }) }),
};

/**
 * Mirrors account preferences (see `user-settings.ts`) to the server while signed in.
 * On sign-in, what was set on this device before signing in is merged into the account
 * and saved; on sign-out the device returns to defaults so the next account starts clean.
 * Preferences are last-write-wins (no versions): they are small and edited by one person.
 */
class SettingsSync {
  private userId: string | null = null;
  private generation = 0;
  /** What the server holds (null until loaded): saves are skipped when nothing changed. */
  private synced: Settings | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stop: (() => void) | null = null;

  async setUser(userId: string | null): Promise<void> {
    if (userId === this.userId) return;
    const previous = this.userId;
    this.userId = userId;
    const gen = ++this.generation;
    this.cancel();
    this.synced = null;
    if (!userId) {
      if (previous) applySettings(DEFAULT_SETTINGS);
      return;
    }
    try {
      const { settings } = await settingsApi.get();
      if (gen !== this.generation) return;
      const merged = mergeOnSignIn(currentSettings(), settings);
      applySettings(merged);
      // Nothing new from this device: the account already has exactly this.
      if (settings && same(merged, settings)) this.synced = merged;
      else await this.save(gen);
    } catch {
      // Offline or API down: keep the local settings; the next change retries the save.
      if (gen === this.generation) this.synced = null;
    }
  }

  /** Start listening to settings changes (idempotent). */
  start(): void {
    if (this.stop) return;
    const onChange = () => {
      if (this.userId) this.schedule();
    };
    const a = useWorkspace.subscribe((s, p) => {
      if (
        s.theme !== p.theme ||
        s.timeZone !== p.timeZone ||
        s.seriesStyle !== p.seriesStyle ||
        s.gridLines !== p.gridLines ||
        s.savedColors !== p.savedColors ||
        s.toolPresets !== p.toolPresets ||
        s.toolDefaultPresets !== p.toolDefaultPresets ||
        s.favoriteTools !== p.favoriteTools
      )
        onChange();
    });
    const b = useScreenerPrefs.subscribe((s, p) => {
      if (s.columns !== p.columns || s.screens !== p.screens) onChange();
    });
    this.stop = () => {
      a();
      b();
    };
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    const gen = this.generation;
    this.timer = setTimeout(() => void this.save(gen).catch(() => {}), SAVE_MS);
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async save(gen: number): Promise<void> {
    if (gen !== this.generation || !this.userId) return;
    const now = currentSettings();
    if (this.synced && same(now, this.synced)) return;
    await settingsApi.put(now);
    if (gen === this.generation) this.synced = now;
  }
}

export const settingsSync = new SettingsSync();
