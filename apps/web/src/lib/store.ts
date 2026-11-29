import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  DEFAULT_STYLE,
  TOOL_IDS,
  type ChartCore,
  type Drawing,
  type DrawingStyle,
  type SeriesKind,
  type ToolId,
} from '@repo/chart-core';
import type { Interval, LayoutState } from '@repo/types';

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

export interface StudyInstance {
  /** Stable per instance: the chart study id, so two SMAs never collide. */
  uid: string;
  type: string;
  params: Record<string, number>;
}

const newUid = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** v0 stored indicator ids with baked-in params ('rsi14'); v1 stores instances. */
const V0_STUDIES: Record<string, Omit<StudyInstance, 'uid'>> = {
  volume: { type: 'volume', params: {} },
  sma20: { type: 'sma', params: { period: 20 } },
  ema50: { type: 'ema', params: { period: 50 } },
  wma20: { type: 'wma', params: { period: 20 } },
  bb: { type: 'bb', params: { period: 20, mult: 2 } },
  vwap: { type: 'vwap', params: {} },
  rsi14: { type: 'rsi', params: { period: 14 } },
  macd: { type: 'macd', params: { fast: 12, slow: 26, signal: 9 } },
  stoch: { type: 'stoch', params: { k: 14, smooth: 3, d: 3 } },
  atr14: { type: 'atr', params: { period: 14 } },
  obv: { type: 'obv', params: {} },
};

export function migrateWorkspace(persisted: unknown, version: number): unknown {
  const state = (persisted ?? {}) as Record<string, unknown>;
  if (version < 1 && Array.isArray(state.studies)) {
    state.studies = (state.studies as unknown[]).flatMap((id) => {
      const v = typeof id === 'string' ? V0_STUDIES[id] : undefined;
      return v ? [{ uid: id as string, ...v }] : [];
    });
  }
  return state;
}

export interface WorkspaceState {
  ticker: string;
  interval: Interval;
  seriesKind: SeriesKind;
  theme: 'dark' | 'light';
  watchlist: string[];
  /** Indicator instances, in the order added. */
  studies: StudyInstance[];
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
  /** Bumped when a whole layout is applied from outside (server load), so views re-sync. */
  layoutRevision: number;
  /** The account layout being edited (signed in), or null for the local workspace. */
  layout: { id: string; name: string; version: number } | null;
  saveStatus: 'idle' | 'saving' | 'saved' | 'error' | 'conflict';
  /** Open "create alert" dialog (not persisted). */
  alertDraft: { ticker: string; price?: number } | null;
  setAlertDraft: (draft: WorkspaceState['alertDraft']) => void;
  setLayout: (layout: WorkspaceState['layout']) => void;
  setSaveStatus: (status: WorkspaceState['saveStatus']) => void;
  /** Replace the workspace with a saved layout (bumps layoutRevision). */
  applyLayout: (state: LayoutState) => void;
  setTicker: (ticker: string) => void;
  setInterval: (interval: Interval) => void;
  setSeriesKind: (kind: SeriesKind) => void;
  toggleTheme: () => void;
  addToWatchlist: (ticker: string) => void;
  removeFromWatchlist: (ticker: string) => void;
  setSearchOpen: (open: boolean) => void;
  addStudy: (type: string, params?: Record<string, number>) => string;
  removeStudy: (uid: string) => void;
  updateStudyParams: (uid: string, params: Record<string, number>) => void;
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
      studies: [{ uid: 'volume', type: 'volume', params: {} }],
      searchOpen: false,
      drawings: {},
      drawingStyle: DEFAULT_STYLE,
      magnet: false,
      activeTool: null,
      selectedDrawing: null,
      chart: null,
      hydrated: false,
      layoutRevision: 0,
      layout: null,
      saveStatus: 'idle',
      alertDraft: null,
      setAlertDraft: (alertDraft) => set({ alertDraft }),
      setLayout: (layout) => set({ layout }),
      setSaveStatus: (saveStatus) => set({ saveStatus }),
      applyLayout: (l) =>
        set((s) => ({
          ticker: l.ticker,
          interval: l.interval,
          seriesKind: l.seriesKind,
          watchlist: l.watchlist,
          studies: l.studies,
          // Unknown tools (from a newer client) are dropped rather than crashing the chart.
          drawings: Object.fromEntries(
            Object.entries(l.drawings).map(([t, list]) => [
              t,
              list.filter((d): d is Drawing => (TOOL_IDS as readonly string[]).includes(d.tool)),
            ]),
          ),
          drawingStyle: l.drawingStyle,
          magnet: l.magnet,
          selectedDrawing: null,
          activeTool: null,
          layoutRevision: s.layoutRevision + 1,
        })),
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
      addStudy: (type, params = {}) => {
        const uid = newUid();
        set((s) => ({ studies: [...s.studies, { uid, type, params }] }));
        return uid;
      },
      removeStudy: (uid) => set((s) => ({ studies: s.studies.filter((x) => x.uid !== uid) })),
      updateStudyParams: (uid, params) =>
        set((s) => ({ studies: s.studies.map((x) => (x.uid === uid ? { ...x, params } : x)) })),
    }),
    {
      // Keep the key stable forever; schema changes go through `version` + `migrate`.
      name: 'workspace:v1',
      version: 1,
      migrate: migrateWorkspace,
      storage: createJSONStorage(() => localStorage),
      // Rehydrated in an effect after mount so SSR markup matches the first client render.
      skipHydration: true,
      onRehydrateStorage: () => () => useWorkspace.setState({ hydrated: true }),
      // The active account layout id is remembered per device; the layout itself lives on the server.
      partialize: ({
        layout,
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
        layout,
      }),
    },
  ),
);

/** The account-saved part of the workspace (theme stays per device). */
export function layoutStateOf(s: WorkspaceState): LayoutState {
  return {
    ticker: s.ticker,
    interval: s.interval,
    seriesKind: s.seriesKind,
    watchlist: s.watchlist,
    studies: s.studies,
    drawings: s.drawings,
    drawingStyle: s.drawingStyle,
    magnet: s.magnet,
  };
}

/** A fresh workspace: used after sign-out and for new/replacement account layouts. */
export const DEFAULT_LAYOUT_STATE: LayoutState = {
  ticker: 'BINANCE:BTCUSDT',
  interval: '1h',
  seriesKind: 'candles',
  watchlist: DEFAULT_WATCHLIST,
  studies: [{ uid: 'volume', type: 'volume', params: {} }],
  drawings: {},
  drawingStyle: DEFAULT_STYLE,
  magnet: false,
};
