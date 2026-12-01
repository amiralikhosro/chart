import type { UserSettings } from '@repo/types';
import type { SeriesStyle, ToolId } from '@repo/chart-core';
import { MAX_SAVED_COLORS, type ToolPreset } from './drawing-presets';
import { DEFAULT_COLUMNS, normalizeColumns, useScreenerPrefs } from './screener-prefs';
import { useWorkspace } from './store';

/**
 * Account preferences: theme, time zone, chart look, drawing templates, colors, favorite
 * tools and screener columns/screens. They live in the workspace and screener stores (and
 * localStorage) and are mirrored to `/v1/settings` while signed in (`settings-sync.ts`).
 * Toolbar positions stay per device (they depend on the screen).
 */
export type Settings = Required<UserSettings>;

export const MAX_FAVORITE_TOOLS = 24;
const MAX_PRESETS_PER_TOOL = 50;

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  timeZone: 'local',
  seriesStyle: {},
  gridLines: { vert: true, horz: true },
  savedColors: [],
  toolPresets: {},
  toolDefaultPresets: {},
  favoriteTools: [],
  screenerColumns: DEFAULT_COLUMNS,
  screens: [],
};

/** The settings currently in the stores. */
export function currentSettings(): Settings {
  const w = useWorkspace.getState();
  const s = useScreenerPrefs.getState();
  return {
    theme: w.theme,
    timeZone: w.timeZone,
    seriesStyle: w.seriesStyle as Settings['seriesStyle'],
    gridLines: w.gridLines,
    savedColors: w.savedColors,
    toolPresets: w.toolPresets as Settings['toolPresets'],
    toolDefaultPresets: w.toolDefaultPresets,
    favoriteTools: w.favoriteTools,
    screenerColumns: s.columns,
    screens: s.screens,
  };
}

/** Writes settings into the stores (and so into localStorage). */
export function applySettings(next: Settings): void {
  useWorkspace.setState({
    theme: next.theme,
    timeZone: next.timeZone,
    seriesStyle: next.seriesStyle as SeriesStyle,
    gridLines: next.gridLines,
    savedColors: next.savedColors,
    toolPresets: next.toolPresets as Record<string, ToolPreset[]>,
    toolDefaultPresets: next.toolDefaultPresets,
    favoriteTools: next.favoriteTools as ToolId[],
  });
  useScreenerPrefs.setState({
    columns: normalizeColumns(next.screenerColumns),
    screens: next.screens.map((s) => ({ ...s, columns: normalizeColumns(s.columns) })),
  });
}

/** Fills missing keys (settings saved by an older client) with defaults. */
export function withDefaults(s: UserSettings | null | undefined): Settings {
  return { ...DEFAULT_SETTINGS, ...stripUndefined(s ?? {}) } as Settings;
}

/**
 * What an account ends up with when someone signs in on this device. Anything changed
 * here (differs from the default) is kept and saved to the account; everything else comes
 * from the account. Lists are merged rather than replaced: colors, favorite tools, tool
 * templates and saved screens from both sides survive.
 */
export function mergeOnSignIn(local: Settings, account: UserSettings | null): Settings {
  const server = withDefaults(account);
  if (!account) return { ...local };
  const changed = <K extends keyof Settings>(k: K) => !same(local[k], DEFAULT_SETTINGS[k]);
  const pick = <K extends keyof Settings>(k: K) => (changed(k) ? local[k] : server[k]);

  const toolPresets: Settings['toolPresets'] = { ...server.toolPresets };
  for (const [tool, list] of Object.entries(local.toolPresets)) {
    const theirs = toolPresets[tool] ?? [];
    const names = new Set(theirs.map((p) => p.name));
    const ids = new Set(theirs.map((p) => p.id));
    const mine = list.filter((p) => !ids.has(p.id) && !names.has(p.name));
    toolPresets[tool] = [...theirs, ...mine].slice(0, MAX_PRESETS_PER_TOOL);
  }
  // A default only counts when its template exists in the merged list.
  const toolDefaultPresets: Settings['toolDefaultPresets'] = {};
  for (const [tool, id] of Object.entries({
    ...server.toolDefaultPresets,
    ...local.toolDefaultPresets,
  })) {
    if (toolPresets[tool]?.some((p) => p.id === id)) toolDefaultPresets[tool] = id;
  }

  const screens = new Map(server.screens.map((s) => [s.name, s]));
  for (const s of local.screens) screens.set(s.name, s); // the edit on this device is newer

  return {
    theme: pick('theme'),
    timeZone: pick('timeZone'),
    seriesStyle: pick('seriesStyle'),
    gridLines: pick('gridLines'),
    screenerColumns: pick('screenerColumns'),
    savedColors: unique([...local.savedColors, ...server.savedColors]).slice(0, MAX_SAVED_COLORS),
    favoriteTools: unique([...server.favoriteTools, ...local.favoriteTools]).slice(
      0,
      MAX_FAVORITE_TOOLS,
    ),
    toolPresets,
    toolDefaultPresets,
    screens: [...screens.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 30),
  };
}

/**
 * Three-way merge used for every save and refresh while signed in. `base` is what this
 * device last read from or wrote to the account, `local` is what it has now and `server`
 * is what the account holds now (another tab or device may have written since). Whatever
 * this device changed since `base` wins; everything else comes from the account. Tool
 * templates and their defaults merge per tool, so templates saved elsewhere survive an
 * unrelated edit here (a stale tab used to overwrite them with its own empty list).
 */
export function rebase(local: Settings, base: Settings, server: Settings): Settings {
  const pick = <K extends keyof Settings>(k: K): Settings[K] =>
    same(local[k], base[k]) ? server[k] : local[k];
  const perTool = <T>(
    l: Record<string, T>,
    b: Record<string, T>,
    s: Record<string, T>,
  ): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const tool of new Set([...Object.keys(l), ...Object.keys(b), ...Object.keys(s)])) {
      const v = same(l[tool], b[tool]) ? s[tool] : l[tool];
      if (v !== undefined) out[tool] = v;
    }
    return out;
  };
  const toolPresets = perTool(local.toolPresets, base.toolPresets, server.toolPresets);
  const toolDefaultPresets: Settings['toolDefaultPresets'] = {};
  for (const [tool, id] of Object.entries(
    perTool(local.toolDefaultPresets, base.toolDefaultPresets, server.toolDefaultPresets),
  )) {
    if (toolPresets[tool]?.some((p) => p.id === id)) toolDefaultPresets[tool] = id;
  }
  return {
    theme: pick('theme'),
    timeZone: pick('timeZone'),
    seriesStyle: pick('seriesStyle'),
    gridLines: pick('gridLines'),
    savedColors: pick('savedColors'),
    favoriteTools: pick('favoriteTools'),
    screenerColumns: pick('screenerColumns'),
    screens: pick('screens'),
    toolPresets,
    toolDefaultPresets,
  };
}

const unique = <T>(xs: T[]) => [...new Set(xs)];

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Deep equality for plain JSON values (key order ignored). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) =>
    same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}
