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
  searchOpen: boolean;
  setTicker: (ticker: string) => void;
  setInterval: (interval: Interval) => void;
  setSeriesKind: (kind: SeriesKind) => void;
  toggleTheme: () => void;
  addToWatchlist: (ticker: string) => void;
  removeFromWatchlist: (ticker: string) => void;
  setSearchOpen: (open: boolean) => void;
}

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set) => ({
      ticker: 'BINANCE:BTCUSDT',
      interval: '1h',
      seriesKind: 'candles',
      theme: 'dark',
      watchlist: DEFAULT_WATCHLIST,
      searchOpen: false,
      setTicker: (ticker) => set({ ticker, searchOpen: false }),
      setInterval: (interval) => set({ interval }),
      setSeriesKind: (seriesKind) => set({ seriesKind }),
      toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
      addToWatchlist: (t) =>
        set((s) => (s.watchlist.includes(t) ? s : { watchlist: [...s.watchlist, t] })),
      removeFromWatchlist: (t) => set((s) => ({ watchlist: s.watchlist.filter((w) => w !== t) })),
      setSearchOpen: (searchOpen) => set({ searchOpen }),
    }),
    {
      name: 'workspace:v1',
      storage: createJSONStorage(() => localStorage),
      // Rehydrated in an effect after mount so SSR markup matches the first client render.
      skipHydration: true,
      partialize: ({ ticker, interval, seriesKind, theme, watchlist }) => ({
        ticker,
        interval,
        seriesKind,
        theme,
        watchlist,
      }),
    },
  ),
);
