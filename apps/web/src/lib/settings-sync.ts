import { z } from 'zod';
import { UserSettings, type SettingsResponse } from '@repo/types';
import { API_URL } from './config';
import { safeStorage } from './safe-storage';
import { useScreenerPrefs } from './screener-prefs';
import { useWorkspace } from './store';
import {
  DEFAULT_SETTINGS,
  applySettings,
  currentSettings,
  mergeOnSignIn,
  rebase,
  same,
  withDefaults,
  type Settings,
} from './user-settings';

const SAVE_MS = 1000;
/** A tab coming back into view re-reads the account at most this often. */
const REFRESH_MS = 5000;
/** What the account held at this device's last sync: the merge base survives a reload. */
const BASE_KEY = 'settings-base:v1';
const Base = z.object({ userId: z.string(), settings: UserSettings });

function readBase(userId: string): Settings | null {
  try {
    const parsed = Base.safeParse(JSON.parse(safeStorage().getItem(BASE_KEY) as string));
    return parsed.success && parsed.data.userId === userId
      ? withDefaults(parsed.data.settings)
      : null;
  } catch {
    return null;
  }
}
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
 *
 * Every save and every refresh re-reads the account and rebases this device's changes
 * onto it (`rebase`): the server stores one document per user, so a blind PUT from a
 * stale tab or another device would wipe templates and favorites saved elsewhere.
 * Syncs run one at a time.
 */
class SettingsSync {
  private userId: string | null = null;
  private generation = 0;
  /** What the server held at the last sync (null until loaded): the merge base. */
  private synced: Settings | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stop: (() => void) | null = null;
  private queue: Promise<void> = Promise.resolve();
  private lastRefresh = 0;

  async setUser(userId: string | null): Promise<void> {
    if (userId === this.userId) return;
    const previous = this.userId;
    this.userId = userId;
    const gen = ++this.generation;
    this.cancel();
    this.synced = null;
    if (!userId) {
      if (previous) {
        // The defaults below are not edits of this account's settings.
        safeStorage().removeItem(BASE_KEY);
        applySettings(DEFAULT_SETTINGS);
      }
      return;
    }
    this.synced = readBase(userId);
    await this.enqueue(gen);
  }

  /** Saves a pending change now (call before signing out: afterwards it can't be saved). */
  async flush(): Promise<void> {
    if (!this.timer) return this.queue;
    this.cancel();
    await this.enqueue(this.generation);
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
    // Pick up what other tabs and devices saved while this one was in the background.
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !this.userId) return;
      if (Date.now() - this.lastRefresh < REFRESH_MS) return;
      this.lastRefresh = Date.now();
      void this.enqueue(this.generation);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    this.stop = () => {
      a();
      b();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    const gen = this.generation;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.enqueue(gen);
    }, SAVE_MS);
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private enqueue(gen: number): Promise<void> {
    this.queue = this.queue
      .then(() => this.sync(gen))
      .catch((err: unknown) => {
        // Offline or API down: keep the local settings; the next change or focus retries.
        console.warn('[settings] sync failed', err);
      });
    return this.queue;
  }

  /** Reads the account, merges this device's changes into it, applies and saves the result. */
  private async sync(gen: number): Promise<void> {
    if (gen !== this.generation || !this.userId) return;
    const { settings } = await settingsApi.get();
    if (gen !== this.generation) return;
    const server = withDefaults(settings);
    // Read the stores only now: edits made during the request are included.
    const local = currentSettings();
    const next = this.synced ? rebase(local, this.synced, server) : mergeOnSignIn(local, settings);
    if (!same(next, local)) applySettings(next);
    if (settings && same(next, server)) {
      this.remember(next);
      return;
    }
    await settingsApi.put(next);
    if (gen === this.generation) this.remember(next);
  }

  private remember(settings: Settings): void {
    this.synced = settings;
    safeStorage().setItem(BASE_KEY, JSON.stringify({ userId: this.userId, settings }));
  }
}

export const settingsSync = new SettingsSync();
