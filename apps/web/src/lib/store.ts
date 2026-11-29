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
import type { SeriesStyle } from '@repo/chart-core';
import type { ContextMenuState } from '@/components/chart-context-menu';
import {
  DEFAULT_SYNC,
  GRID_SIZE,
  type AlertLine,
  type ChartRecord,
  type Grid,
  type Interval,
  type LayoutState,
  type SyncOptions,
  type WatchlistRecord,
} from '@repo/types';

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
  /** ChartScript source for type 'script'. */
  source?: string;
}

/** One chart of the grid. */
export type ChartState = ChartRecord & {
  studies: StudyInstance[];
  seriesKind: SeriesKind;
  compare: string[];
};

const newUid = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const newChartId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

const DEFAULT_CHART: ChartState = {
  id: 'c1',
  ticker: 'BINANCE:BTCUSDT',
  interval: '1h',
  seriesKind: 'candles',
  studies: [{ uid: 'volume', type: 'volume', params: {} }],
  compare: [],
  scale: { mode: 'normal', invert: false },
};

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

/**
 * Persisted-state migrations (the storage key never changes):
 * v0 → v1: indicator ids → instances. v1 → v2: one chart → charts[] + grid + sync.
 */
export function migrateWorkspace(persisted: unknown, version: number): unknown {
  const state = (persisted ?? {}) as Record<string, unknown>;
  if (version < 1 && Array.isArray(state.studies)) {
    state.studies = (state.studies as unknown[]).flatMap((id) => {
      const v = typeof id === 'string' ? V0_STUDIES[id] : undefined;
      return v ? [{ uid: id as string, ...v }] : [];
    });
  }
  if (version < 2) {
    const chart: ChartState = {
      id: 'c1',
      ticker: (state.ticker as string) ?? DEFAULT_CHART.ticker,
      interval: (state.interval as Interval) ?? DEFAULT_CHART.interval,
      seriesKind: (state.seriesKind as SeriesKind) ?? DEFAULT_CHART.seriesKind,
      studies: (state.studies as StudyInstance[]) ?? DEFAULT_CHART.studies,
      compare: [],
      scale: DEFAULT_CHART.scale,
    };
    for (const k of ['ticker', 'interval', 'seriesKind', 'studies']) delete state[k];
    Object.assign(state, { charts: [chart], activeChart: 'c1', grid: '1', sync: DEFAULT_SYNC });
  }
  if (version < 4 && !Array.isArray(state.watchlists)) {
    // v4: several watchlists; the old list becomes the first one.
    const symbols = Array.isArray(state.watchlist)
      ? (state.watchlist as string[])
      : DEFAULT_WATCHLIST;
    Object.assign(state, {
      watchlists: [{ id: 'w1', name: 'Watchlist', symbols }],
      activeWatchlist: 'w1',
    });
  }
  if (version < 3 && Array.isArray(state.charts)) {
    // v3: per-chart price scale.
    state.charts = (state.charts as ChartState[]).map((c) => ({
      ...c,
      scale: c.scale ?? DEFAULT_CHART.scale,
    }));
  }
  return state;
}

export interface WorkspaceState {
  charts: ChartState[];
  activeChart: string;
  grid: Grid;
  sync: SyncOptions;
  /** Mirrors of the active chart (convenience for single-chart UI: header, legend, search). */
  ticker: string;
  interval: Interval;
  seriesKind: SeriesKind;
  studies: StudyInstance[];
  theme: 'dark' | 'light';
  /** Symbols of the active watchlist (mirror; change through the watchlist setters). */
  watchlist: string[];
  watchlists: WatchlistRecord[];
  activeWatchlist: string;
  searchOpen: boolean;
  /** What picking a symbol in the search does: switch the chart, or add a comparison. */
  /** What picking a result does: open it, compare with it, or add it to the watchlist. */
  searchMode: 'symbol' | 'compare' | 'watchlist';
  /** Chart waiting for the user to click the bar where bar replay starts. */
  replayPick: string | null;
  /** Drawings per ticker (shared by every chart and interval of that symbol). */
  drawings: Record<string, Drawing[]>;
  drawingStyle: DrawingStyle;
  magnet: boolean;
  /** Time zone of chart axes and the clock ('local' or an IANA zone); per device. */
  timeZone: string;
  setTimeZone: (zone: string) => void;
  /** Chart grid lines (all charts; per device). */
  gridLines: { vert: boolean; horz: boolean };
  setGridLines: (gridLines: { vert: boolean; horz: boolean }) => void;
  /** User overrides of the price series' look (all charts; per device). */
  seriesStyle: SeriesStyle;
  setSeriesStyle: (style: SeriesStyle) => void;
  /** Series (candle) settings dialog open (not persisted). */
  seriesSettingsOpen: boolean;
  setSeriesSettingsOpen: (open: boolean) => void;
  /** How the magnet snaps when on. */
  magnetMode: 'weak' | 'strong';
  setMagnetMode: (mode: 'weak' | 'strong') => void;
  /** Not persisted: the active tool, the selected drawing and the active chart's core. */
  activeTool: ToolId | null;
  selectedDrawing: string | null;
  /** Every selected drawing on the active chart, primary first (not persisted). */
  selectedDrawings: string[];
  chart: ChartCore | null;
  /** True once persisted state has been loaded (see Workspace). */
  hydrated: boolean;
  /** Bumped when a whole layout is applied from outside (server load), so views re-sync. */
  layoutRevision: number;
  /** The account layout being edited (signed in), or null for the local workspace. */
  layout: { id: string; name: string; version: number } | null;
  saveStatus: 'idle' | 'saving' | 'saved' | 'error' | 'conflict';
  /** Open "create alert" dialog (not persisted). */
  alertDraft: {
    ticker: string;
    price?: number;
    /** From the script editor: alert on one of the script's alert(…) conditions. */
    script?: { name: string; source: string; inputs: number[] };
    /** From a drawing: alert when price crosses this line. */
    line?: { line: AlertLine; drawingId: string; label: string };
  } | null;
  setAlertDraft: (draft: WorkspaceState['alertDraft']) => void;
  setLayout: (layout: WorkspaceState['layout']) => void;
  setSaveStatus: (status: WorkspaceState['saveStatus']) => void;
  /** Replace the workspace with a saved layout (bumps layoutRevision). */
  applyLayout: (state: LayoutState) => void;
  createWatchlist: (name: string, symbols?: string[]) => void;
  renameWatchlist: (id: string, name: string) => void;
  deleteWatchlist: (id: string) => void;
  selectWatchlist: (id: string) => void;
  setActiveChart: (id: string) => void;
  setGrid: (grid: Grid) => void;
  setSync: (patch: Partial<SyncOptions>) => void;
  /** Active chart (and every chart when symbol sync is on). */
  setTicker: (ticker: string) => void;
  /** Active chart (and every chart when interval sync is on). */
  setInterval: (interval: Interval) => void;
  setSeriesKind: (kind: SeriesKind) => void;
  /** Active chart's price scale. */
  setScale: (scale: ChartState['scale']) => void;
  toggleTheme: () => void;
  addToWatchlist: (ticker: string) => void;
  removeFromWatchlist: (ticker: string) => void;
  setSearchOpen: (open: boolean, mode?: WorkspaceState['searchMode']) => void;
  setReplayPick: (chartId: string | null) => void;
  addCompare: (ticker: string) => void;
  removeCompare: (ticker: string) => void;
  addStudy: (type: string, params?: Record<string, number>, source?: string) => string;
  /** Replace a script study's source (keeps its inputs where they still apply). */
  updateStudySource: (uid: string, source: string) => void;
  removeStudy: (uid: string) => void;
  updateStudyParams: (uid: string, params: Record<string, number>) => void;
  setDrawings: (ticker: string, drawings: Drawing[]) => void;
  setDrawingStyle: (style: DrawingStyle) => void;
  toggleMagnet: () => void;
  setActiveTool: (tool: ToolId | null) => void;
  setSelectedDrawing: (id: string | null, ids?: string[]) => void;
  /** Open right-click menu on the active chart (not persisted). */
  contextMenu: ContextMenuState | null;
  setContextMenu: (menu: ContextMenuState | null) => void;
  /** Drawing whose settings dialog is open (not persisted). */
  drawingSettings: string | null;
  setDrawingSettings: (id: string | null) => void;
  /** Registers a chart's core; `chart` follows the active one. */
  registerChart: (id: string, core: ChartCore | null) => void;
}

/** Live chart cores by chart id (not state: cores are mutable objects). */
const cores = new Map<string, ChartCore>();

/** Recomputes the active-chart mirrors after `charts`/`activeChart` change. */
/**
 * Watchlist state with the active list's symbols mirrored into `watchlist`. With no lists
 * (layouts saved before lists existed) `fallback` becomes the first one.
 */
function withLists(lists: WatchlistRecord[], fallback: string[], active: string) {
  const all = lists.length ? lists : [{ id: 'w1', name: 'Watchlist', symbols: fallback }];
  const current = all.find((w) => w.id === active) ?? all[0]!;
  return { watchlists: all, activeWatchlist: current.id, watchlist: current.symbols };
}

function updateList(s: WorkspaceState, f: (symbols: string[]) => string[]) {
  const symbols = f(s.watchlist).slice(0, 500);
  return withLists(
    s.watchlists.map((w) => (w.id === s.activeWatchlist ? { ...w, symbols } : w)),
    symbols,
    s.activeWatchlist,
  );
}

function withCharts(charts: ChartState[], activeChart: string) {
  const active = charts.find((c) => c.id === activeChart) ?? charts[0]!;
  return {
    charts,
    activeChart: active.id,
    ticker: active.ticker,
    interval: active.interval,
    seriesKind: active.seriesKind,
    studies: active.studies,
    chart: cores.get(active.id) ?? null,
  };
}

const updateActive = (s: WorkspaceState, patch: (c: ChartState) => ChartState) =>
  withCharts(
    s.charts.map((c) => (c.id === s.activeChart ? patch(c) : c)),
    s.activeChart,
  );

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set) => ({
      ...withCharts([DEFAULT_CHART], 'c1'),
      grid: '1',
      sync: DEFAULT_SYNC,
      theme: 'dark',
      ...withLists([], DEFAULT_WATCHLIST, ''),
      searchOpen: false,
      searchMode: 'symbol',
      replayPick: null,
      drawings: {},
      drawingStyle: DEFAULT_STYLE,
      magnet: false,
      magnetMode: 'strong',
      timeZone: 'local',
      setTimeZone: (timeZone) => set({ timeZone }),
      seriesStyle: {},
      setSeriesStyle: (seriesStyle) => set({ seriesStyle }),
      gridLines: { vert: true, horz: true },
      setGridLines: (gridLines) => set({ gridLines }),
      seriesSettingsOpen: false,
      setSeriesSettingsOpen: (seriesSettingsOpen) => set({ seriesSettingsOpen }),
      activeTool: null,
      selectedDrawing: null,
      selectedDrawings: [],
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
          ...withCharts(l.charts as ChartState[], l.activeChart),
          grid: l.grid,
          sync: l.sync,
          ...withLists(l.watchlists, l.watchlist, l.activeWatchlist),
          // Unknown tools (from a newer client) are dropped rather than crashing the chart.
          drawings: Object.fromEntries(
            Object.entries(l.drawings).map(([t, list]) => [
              t,
              list.filter((d): d is Drawing => (TOOL_IDS as readonly string[]).includes(d.tool)),
            ]),
          ),
          drawingStyle: l.drawingStyle,
          magnet: l.magnet,
          magnetMode: l.magnetMode,
          selectedDrawing: null,
          selectedDrawings: [],
          activeTool: null,
          layoutRevision: s.layoutRevision + 1,
        })),
      setActiveChart: (id) =>
        set((s) =>
          s.activeChart === id
            ? s
            : {
                ...withCharts(s.charts, id),
                selectedDrawing: null,
                selectedDrawings: [],
                activeTool: null,
              },
        ),
      setGrid: (grid) =>
        set((s) => {
          const n = GRID_SIZE[grid];
          const active = s.charts.find((c) => c.id === s.activeChart)!;
          // Shrinking keeps the active chart; growing clones it.
          let charts = s.charts.slice(0, n);
          if (!charts.includes(active)) charts = [...charts.slice(0, n - 1), active];
          while (charts.length < n) {
            charts = [
              ...charts,
              {
                ...active,
                id: newChartId(),
                studies: active.studies.map((x) => ({ ...x, uid: newUid() })),
              },
            ];
          }
          return { grid, ...withCharts(charts, s.activeChart) };
        }),
      setSync: (patch) => set((s) => ({ sync: { ...s.sync, ...patch } })),
      setTicker: (ticker) =>
        set((s) => ({
          searchOpen: false,
          ...withCharts(
            s.charts.map((c) => (c.id === s.activeChart || s.sync.symbol ? { ...c, ticker } : c)),
            s.activeChart,
          ),
        })),
      setInterval: (interval) =>
        set((s) =>
          withCharts(
            s.charts.map((c) =>
              c.id === s.activeChart || s.sync.interval ? { ...c, interval } : c,
            ),
            s.activeChart,
          ),
        ),
      setSeriesKind: (seriesKind) => set((s) => updateActive(s, (c) => ({ ...c, seriesKind }))),
      setScale: (scale) => set((s) => updateActive(s, (c) => ({ ...c, scale }))),
      toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
      addToWatchlist: (t) =>
        set((s) => (s.watchlist.includes(t) ? s : updateList(s, (l) => [...l, t]))),
      removeFromWatchlist: (t) => set((s) => updateList(s, (l) => l.filter((w) => w !== t))),
      createWatchlist: (name, symbols = []) =>
        set((s) => {
          if (s.watchlists.length >= 20) return s;
          const id = `w${Date.now().toString(36)}`;
          return withLists(
            [...s.watchlists, { id, name, symbols: [...new Set(symbols)].slice(0, 500) }],
            [],
            id,
          );
        }),
      renameWatchlist: (id, name) =>
        set((s) =>
          withLists(
            s.watchlists.map((w) => (w.id === id ? { ...w, name } : w)),
            s.watchlist,
            s.activeWatchlist,
          ),
        ),
      deleteWatchlist: (id) =>
        set((s) => {
          if (s.watchlists.length <= 1) return s;
          const rest = s.watchlists.filter((w) => w.id !== id);
          return withLists(rest, [], s.activeWatchlist === id ? rest[0]!.id : s.activeWatchlist);
        }),
      selectWatchlist: (id) => set((s) => withLists(s.watchlists, s.watchlist, id)),
      setSearchOpen: (searchOpen, searchMode = 'symbol') => set({ searchOpen, searchMode }),
      setReplayPick: (replayPick) => set({ replayPick }),
      addCompare: (ticker) =>
        set((s) => ({
          searchOpen: false,
          ...updateActive(s, (c) =>
            c.ticker === ticker || c.compare.includes(ticker) || c.compare.length >= 3
              ? c
              : { ...c, compare: [...c.compare, ticker] },
          ),
        })),
      removeCompare: (ticker) =>
        set((s) =>
          updateActive(s, (c) => ({ ...c, compare: c.compare.filter((t) => t !== ticker) })),
        ),
      setDrawings: (ticker, list) =>
        set((s) => {
          const drawings = { ...s.drawings };
          if (list.length) drawings[ticker] = list;
          else delete drawings[ticker];
          return { drawings };
        }),
      setDrawingStyle: (drawingStyle) => set({ drawingStyle }),
      toggleMagnet: () => set((s) => ({ magnet: !s.magnet })),
      setMagnetMode: (magnetMode) => set({ magnetMode, magnet: true }),
      setActiveTool: (activeTool) => set({ activeTool }),
      setSelectedDrawing: (selectedDrawing, ids) =>
        set({
          selectedDrawing,
          selectedDrawings: ids ?? (selectedDrawing ? [selectedDrawing] : []),
        }),
      drawingSettings: null,
      contextMenu: null,
      setContextMenu: (contextMenu) => set({ contextMenu }),
      setDrawingSettings: (drawingSettings) => set({ drawingSettings }),
      registerChart: (id, core) => {
        if (core) cores.set(id, core);
        else cores.delete(id);
        set((s) => (s.activeChart === id ? { chart: core } : {}));
      },
      addStudy: (type, params = {}, source) => {
        const uid = newUid();
        const inst: StudyInstance =
          source === undefined ? { uid, type, params } : { uid, type, params, source };
        set((s) => updateActive(s, (c) => ({ ...c, studies: [...c.studies, inst] })));
        return uid;
      },
      updateStudySource: (uid, source) =>
        set((s) =>
          withCharts(
            s.charts.map((c) => ({
              ...c,
              studies: c.studies.map((x) => (x.uid === uid ? { ...x, source } : x)),
            })),
            s.activeChart,
          ),
        ),
      removeStudy: (uid) =>
        set((s) =>
          updateActive(s, (c) => ({ ...c, studies: c.studies.filter((x) => x.uid !== uid) })),
        ),
      updateStudyParams: (uid, params) =>
        set((s) =>
          updateActive(s, (c) => ({
            ...c,
            studies: c.studies.map((x) => (x.uid === uid ? { ...x, params } : x)),
          })),
        ),
    }),
    {
      // Keep the key stable forever; schema changes go through `version` + `migrate`.
      name: 'workspace:v1',
      version: 4,
      migrate: migrateWorkspace,
      storage: createJSONStorage(() => localStorage),
      // Rehydrated in an effect after mount so SSR markup matches the first client render.
      skipHydration: true,
      onRehydrateStorage: () => () => {
        // Persisted charts are restored; recompute the active-chart mirrors from them.
        const s = useWorkspace.getState();
        useWorkspace.setState({ ...withCharts(s.charts, s.activeChart), hydrated: true });
      },
      // The active account layout id is remembered per device; the layout itself lives on the server.
      partialize: (s) => ({
        charts: s.charts,
        activeChart: s.activeChart,
        grid: s.grid,
        sync: s.sync,
        theme: s.theme,
        timeZone: s.timeZone,
        seriesStyle: s.seriesStyle,
        gridLines: s.gridLines,
        watchlist: s.watchlist,
        watchlists: s.watchlists,
        activeWatchlist: s.activeWatchlist,
        drawings: s.drawings,
        drawingStyle: s.drawingStyle,
        magnet: s.magnet,
        magnetMode: s.magnetMode,
        layout: s.layout,
      }),
    },
  ),
);

/** The account-saved part of the workspace (theme stays per device). */
export function layoutStateOf(s: WorkspaceState): LayoutState {
  return {
    version: 2,
    charts: s.charts,
    activeChart: s.activeChart,
    grid: s.grid,
    sync: s.sync,
    watchlist: s.watchlist,
    watchlists: s.watchlists,
    activeWatchlist: s.activeWatchlist,
    drawings: s.drawings,
    drawingStyle: s.drawingStyle,
    magnet: s.magnet,
    magnetMode: s.magnetMode,
  };
}

/** A fresh workspace: used after sign-out and for new/replacement account layouts. */
export const DEFAULT_LAYOUT_STATE: LayoutState = {
  version: 2,
  charts: [DEFAULT_CHART],
  activeChart: 'c1',
  grid: '1',
  sync: DEFAULT_SYNC,
  watchlist: DEFAULT_WATCHLIST,
  watchlists: [{ id: 'w1', name: 'Watchlist', symbols: DEFAULT_WATCHLIST }],
  activeWatchlist: 'w1',
  drawings: {},
  drawingStyle: DEFAULT_STYLE,
  magnet: false,
  magnetMode: 'strong',
};
