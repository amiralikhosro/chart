import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { SeriesKind } from '@repo/chart-core';
import type { Interval } from '@repo/types';

export const DEFAULT_WATCHLIST = [
  'BINANCE:BTCUSDT',
  'BINANCE:ETHUSDT',
  'BINANCE:SOLUSDT',
  'BINANCE:BNBUSDT',
  'BINANCE:XRPUSDT',
  'BINANCE:ADAUSDT',
  'BINANCE:DOGEUSDT',
  'BINANCE:AVAXUSDT',
];

interface WorkspaceState {
  ticker: string;
  interval: Interval;
  seriesKind: SeriesKind;
  theme: 'dark' | 'light';
  watchlist: string[];
  /** Enabled indicator ids, in the order added. */
  studies: string[];
  searchOpen: boolean;
  setTicker: (ticker: string) => void;
  setInterval: (interval: Interval) => void;
  setSeriesKind: (kind: SeriesKind) => void;
  toggleTheme: () => void;
  addToWatchlist: (ticker: string) => void;
  removeFromWatchlist: (ticker: string) => void;
  setSearchOpen: (open: boolean) => void;
  toggleStudy: (id: string) => void;
}

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set) => ({
      ticker: 'BINANCE:BTCUSDT',
      interval: '1h',
      seriesKind: 'candles',
      theme: 'dark',
      watchlist: DEFAULT_WATCHLIST,
      studies: ['volume'],
      searchOpen: false,
      setTicker: (ticker) => set({ ticker, searchOpen: false }),
      setInterval: (interval) => set({ interval }),
      setSeriesKind: (seriesKind) => set({ seriesKind }),
      toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
      addToWatchlist: (t) =>
        set((s) => (s.watchlist.includes(t) ? s : { watchlist: [...s.watchlist, t] })),
      removeFromWatchlist: (t) => set((s) => ({ watchlist: s.watchlist.filter((w) => w !== t) })),
      setSearchOpen: (searchOpen) => set({ searchOpen }),
      toggleStudy: (id) =>
        set((s) => ({
          studies: s.studies.includes(id) ? s.studies.filter((x) => x !== id) : [...s.studies, id],
        })),
    }),
    {
      name: 'workspace:v1',
      storage: createJSONStorage(() => localStorage),
      // Rehydrated in an effect after mount so SSR markup matches the first client render.
      skipHydration: true,
      partialize: ({ ticker, interval, seriesKind, theme, watchlist, studies }) => ({
        ticker,
        interval,
        seriesKind,
        theme,
        watchlist,
        studies,
      }),
    },
  ),
);
