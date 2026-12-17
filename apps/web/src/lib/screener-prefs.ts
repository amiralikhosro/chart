import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { safeStorage } from './safe-storage';

/** Every screener column, in display order. `name` is always shown. */
export const SCREENER_COLUMNS = [
  'name',
  'price',
  'change',
  'week',
  'month',
  'm3',
  'ytd',
  'year',
  'high',
  'low',
  'range',
  'volume',
  'relVolume',
  'funding',
] as const;
export type ScreenerColumn = (typeof SCREENER_COLUMNS)[number];

export const DEFAULT_COLUMNS: ScreenerColumn[] = [
  'name',
  'price',
  'change',
  'week',
  'month',
  'high',
  'low',
  'range',
  'volume',
  'relVolume',
];

/** A named screen: the URL query string of a screener state, plus its column set. */
export interface SavedScreen {
  name: string;
  query: string;
  columns: ScreenerColumn[];
}

export const MAX_SCREENS = 30;

interface ScreenerPrefs {
  columns: ScreenerColumn[];
  screens: SavedScreen[];
  toggleColumn: (c: ScreenerColumn) => void;
  setColumns: (c: ScreenerColumn[]) => void;
  /** Saves (or overwrites, by name) a screen. Returns false when the list is full. */
  saveScreen: (s: SavedScreen) => boolean;
  deleteScreen: (name: string) => void;
}

/** Keeps column order canonical, `name` first, and drops unknown keys from old data. */
export function normalizeColumns(cols: readonly string[]): ScreenerColumn[] {
  const set = new Set(cols);
  set.add('name');
  return SCREENER_COLUMNS.filter((c) => set.has(c));
}

export const useScreenerPrefs = create<ScreenerPrefs>()(
  persist(
    (set, get) => ({
      columns: DEFAULT_COLUMNS,
      screens: [],
      toggleColumn: (c) =>
        set((s) => ({
          columns: normalizeColumns(
            s.columns.includes(c) ? s.columns.filter((x) => x !== c) : [...s.columns, c],
          ),
        })),
      setColumns: (c) => set({ columns: normalizeColumns(c) }),
      saveScreen: (screen) => {
        const name = screen.name.trim().slice(0, 40);
        if (!name) return false;
        const rest = get().screens.filter((s) => s.name !== name);
        if (rest.length >= MAX_SCREENS) return false;
        set({
          screens: [...rest, { ...screen, name, columns: normalizeColumns(screen.columns) }].sort(
            (a, b) => a.name.localeCompare(b.name),
          ),
        });
        return true;
      },
      deleteScreen: (name) => set((s) => ({ screens: s.screens.filter((x) => x.name !== name) })),
    }),
    {
      name: 'screener:v1',
      storage: createJSONStorage(safeStorage),
      partialize: (s) => ({ columns: s.columns, screens: s.screens }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ScreenerPrefs>;
        return {
          ...current,
          columns: Array.isArray(p.columns) ? normalizeColumns(p.columns) : current.columns,
          screens: Array.isArray(p.screens)
            ? p.screens
                .filter((s) => typeof s?.name === 'string' && typeof s.query === 'string')
                .map((s) => ({
                  ...s,
                  columns: normalizeColumns(Array.isArray(s.columns) ? s.columns : DEFAULT_COLUMNS),
                }))
            : [],
        };
      },
    },
  ),
);
