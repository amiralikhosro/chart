import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  DEFAULT_STYLE,
  type ChartCore,
  type Drawing,
  type DrawingStyle,
  type SeriesKind,
  type ToolId,
} from '@repo/chart-core';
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
  /** Drawings per ticker (shared by every interval of that symbol). */
  drawings: Record<string, Drawing[]>;
  drawingStyle: DrawingStyle;
  magnet: boolean;
  /** Not persisted: the active tool, the selected drawing and the live chart. */
  activeTool: ToolId | null;
  selectedDrawing: string | null;
  chart: ChartCore | null;
  /** True once persisted state has been loaded (see Workspace). */
  hydrated: boolean;
  setTicker: (ticker: string) => void;
  setInterval: (interval: Interval) => void;
  setSeriesKind: (kind: SeriesKind) => void;
  toggleTheme: () => void;
  addToWatchlist: (ticker: string) => void;
  removeFromWatchlist: (ticker: string) => void;
  setSearchOpen: (open: boolean) => void;
  toggleStudy: (id: string) => void;
  setDrawings: (ticker: string, drawings: Drawing[]) => void;
  setDrawingStyle: (style: DrawingStyle) => void;
  toggleMagnet: () => void;
  setActiveTool: (tool: ToolId | null) => void;
  setSelectedDrawing: (id: string | null) => void;
  setChart: (chart: ChartCore | null) => void;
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
      drawings: {},
      drawingStyle: DEFAULT_STYLE,
      magnet: false,
      activeTool: null,
      selectedDrawing: null,
      chart: null,
      hydrated: false,
      setTicker: (ticker) => set({ ticker, searchOpen: false }),
      setInterval: (interval) => set({ interval }),
      setSeriesKind: (seriesKind) => set({ seriesKind }),
      toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
      addToWatchlist: (t) =>
        set((s) => (s.watchlist.includes(t) ? s : { watchlist: [...s.watchlist, t] })),
      removeFromWatchlist: (t) => set((s) => ({ watchlist: s.watchlist.filter((w) => w !== t) })),
      setSearchOpen: (searchOpen) => set({ searchOpen }),
      setDrawings: (ticker, list) =>
        set((s) => {
          const drawings = { ...s.drawings };
          if (list.length) drawings[ticker] = list;
          else delete drawings[ticker];
          return { drawings };
        }),
      setDrawingStyle: (drawingStyle) => set({ drawingStyle }),
      toggleMagnet: () => set((s) => ({ magnet: !s.magnet })),
      setActiveTool: (activeTool) => set({ activeTool }),
      setSelectedDrawing: (selectedDrawing) => set({ selectedDrawing }),
      setChart: (chart) => set({ chart }),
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
      onRehydrateStorage: () => () => useWorkspace.setState({ hydrated: true }),
      partialize: ({
        ticker,
        interval,
        seriesKind,
        theme,
        watchlist,
        studies,
        drawings,
        drawingStyle,
        magnet,
      }) => ({
        ticker,
        interval,
        seriesKind,
        theme,
        watchlist,
        studies,
        drawings,
        drawingStyle,
        magnet,
      }),
    },
  ),
);
