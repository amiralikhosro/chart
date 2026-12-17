import { z } from 'zod';
import { Interval } from './core';

/** Drawing as stored in a layout. `tool` stays a string here (validated by chart-core). */
export const DrawingRecord = z.object({
  id: z.string().max(64),
  tool: z.string().max(32),
  points: z
    .array(z.object({ time: z.number().finite(), price: z.number().finite() }))
    // Brush strokes carry up to 400 samples; paths 50; every other tool at most 7 points.
    .max(400),
  style: z.object({
    color: z.string().max(32),
    width: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    dash: z.enum(['solid', 'dashed', 'dotted']),
    opacity: z.number().min(0).max(1).optional(),
  }),
  text: z.string().max(500).optional(),
  /** Name and group in the Objects list. */
  name: z.string().max(60).optional(),
  group: z.string().max(40).optional(),
  /** Per-drawing settings (fill, extension, labels, text size/color, Fib/Gann levels). */
  options: z
    .object({
      fillColor: z.string().max(32).optional(),
      targetColor: z.string().max(32).optional(),
      stopColor: z.string().max(32).optional(),
      fillOpacity: z.number().min(0).max(1).optional(),
      extendLeft: z.boolean().optional(),
      extendRight: z.boolean().optional(),
      showLabels: z.boolean().optional(),
      showPrices: z.boolean().optional(),
      showAxisPrices: z.boolean().optional(),
      showFill: z.boolean().optional(),
      fontSize: z.number().min(8).max(48).optional(),
      textColor: z.string().max(32).optional(),
      textOpacity: z.number().min(0).max(1).optional(),
      levels: z
        .array(
          z.object({
            value: z.number().finite().min(-100).max(100),
            enabled: z.boolean(),
            color: z.string().max(32).optional(),
            fill: z.boolean().optional(),
          }),
        )
        .max(24)
        .optional(),
      logLevels: z.boolean().optional(),
      fibReverse: z.boolean().optional(),
      showTrendLine: z.boolean().optional(),
      levelsAsPercent: z.boolean().optional(),
      accountSize: z.number().finite().positive().max(1e12).optional(),
      riskPercent: z.number().finite().positive().max(100).optional(),
      quantity: z.number().finite().positive().max(1e12).optional(),
      profileRows: z.number().int().min(4).max(200).optional(),
      valueArea: z.number().min(10).max(100).optional(),
      profileWidth: z.number().min(5).max(100).optional(),
      profileSide: z.enum(['left', 'right']).optional(),
      showPoc: z.boolean().optional(),
      showValueArea: z.boolean().optional(),
      pocColor: z.string().max(32).optional(),
      textAlign: z.enum(['left', 'center', 'right']).optional(),
      textVAlign: z.enum(['top', 'middle', 'bottom']).optional(),
      visibleOn: z
        .array(z.enum(['minutes', 'hours', 'days', 'weeks', 'months']))
        .max(5)
        .optional(),
    })
    .optional(),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
});

export const StudyRecord = z.object({
  uid: z.string().max(64),
  /** A built-in indicator id, or 'script' for a ChartScript instance. */
  type: z.string().max(32),
  /** Built-ins: named params. Scripts: input values by index ("0", "1", …). */
  params: z.record(z.string().max(32), z.number().finite()),
  /** ChartScript source (type 'script'): the layout carries the code it runs. */
  source: z
    .string()
    .max(64 * 1024)
    .optional(),
  /** Kept in the legend but not drawn on the chart. */
  hidden: z.boolean().optional(),
});

const SeriesKind = z.enum([
  'candles',
  'bars',
  'line',
  'area',
  'heikin-ashi',
  'hollow-candles',
  'line-markers',
  'step-line',
  'baseline',
  'columns',
  'renko',
  'line-break',
  'kagi',
  'pnf',
  'range',
]);
const DrawingsByTicker = z.record(z.string().max(64), z.array(DrawingRecord).max(1000));

export const ChartRecord = z.object({
  id: z.string().max(32),
  ticker: z.string().max(64),
  interval: Interval,
  seriesKind: SeriesKind,
  studies: z.array(StudyRecord).max(50),
  /** Other symbols overlaid as lines (percent scale). */
  compare: z.array(z.string().max(64)).max(3).default([]),
  /** Price scale mode and direction. */
  scale: z
    .object({ mode: z.enum(['normal', 'log', 'percent', 'indexed']), invert: z.boolean() })
    .default({ mode: 'normal', invert: false }),
});
export type ChartRecord = z.infer<typeof ChartRecord>;

export const Grid = z.enum(['1', '1x2', '2x1', '1x3', '3x1', '2x2', '2x3', '4x2']);
export type Grid = z.infer<typeof Grid>;
/** Charts per grid; names are columns × rows except the stacked ones (`2x1`, `3x1`). */
export const GRID_SIZE: Record<Grid, number> = {
  '1': 1,
  '1x2': 2,
  '2x1': 2,
  '1x3': 3,
  '3x1': 3,
  '2x2': 4,
  '2x3': 6,
  '4x2': 8,
};

export const SyncOptions = z.object({
  symbol: z.boolean(),
  interval: z.boolean(),
  crosshair: z.boolean(),
  time: z.boolean(),
});
export type SyncOptions = z.infer<typeof SyncOptions>;

export const WatchlistRecord = z.object({
  id: z.string().max(32),
  name: z.string().trim().min(1).max(40),
  symbols: z.array(z.string().max(64)).max(500),
});
export type WatchlistRecord = z.infer<typeof WatchlistRecord>;

/**
 * Second timeframe: `chart` shows the primary's symbol on another interval. Charts of the
 * pair share a symbol; the interval is free on each.
 */
export const SecondaryPair = z.object({
  chart: z.string().max(32),
  primary: z.string().max(32),
});
export type SecondaryPair = z.infer<typeof SecondaryPair>;

/** v2: several charts. The part of a workspace saved to an account (theme stays per device). */
const LayoutStateV2 = z.object({
  version: z.literal(2),
  charts: z.array(ChartRecord).min(1).max(8),
  activeChart: z.string().max(32),
  grid: Grid,
  sync: SyncOptions,
  /** The pinned second-timeframe chart, if any (layouts saved before it: none). */
  secondary: SecondaryPair.nullable().default(null),
  /** Symbols of the active watchlist (kept for older clients). */
  watchlist: z.array(z.string().max(64)).max(500),
  /** Every watchlist; empty in layouts saved before lists existed. */
  watchlists: z.array(WatchlistRecord).max(20).default([]),
  activeWatchlist: z.string().max(32).default(''),
  drawings: DrawingsByTicker,
  drawingStyle: DrawingRecord.shape.style,
  magnet: z.boolean(),
  /** How the magnet snaps when on (older layouts: strong). */
  magnetMode: z.enum(['weak', 'strong']).default('strong'),
});

/** v1 (Phase 1): one chart. Upgraded on read. */
const LayoutStateV1 = z.object({
  ticker: z.string().max(64),
  interval: Interval,
  seriesKind: SeriesKind,
  watchlist: z.array(z.string().max(64)).max(500),
  studies: z.array(StudyRecord).max(50),
  drawings: DrawingsByTicker,
  drawingStyle: DrawingRecord.shape.style,
  magnet: z.boolean(),
});

export const DEFAULT_SYNC: SyncOptions = {
  symbol: false,
  interval: false,
  crosshair: true,
  time: false,
};

/** Accepts v1 or v2; always yields v2, so clients and stored copies compare equal. */
export const LayoutState = z.union([
  LayoutStateV2,
  LayoutStateV1.transform((v1): z.infer<typeof LayoutStateV2> => ({
    version: 2,
    charts: [
      {
        id: 'c1',
        ticker: v1.ticker,
        interval: v1.interval,
        seriesKind: v1.seriesKind,
        studies: v1.studies,
        compare: [],
        scale: { mode: 'normal', invert: false },
      },
    ],
    activeChart: 'c1',
    grid: '1',
    sync: DEFAULT_SYNC,
    secondary: null,
    watchlist: v1.watchlist,
    watchlists: [],
    activeWatchlist: '',
    drawings: v1.drawings,
    drawingStyle: v1.drawingStyle,
    magnet: v1.magnet,
    magnetMode: 'strong',
  })),
]);
export type LayoutState = z.output<typeof LayoutState>;

export const LayoutSummary = z.object({
  id: z.string(),
  name: z.string(),
  version: z.number().int(),
  updatedAt: z.string(),
});
export type LayoutSummary = z.infer<typeof LayoutSummary>;

export const Layout = LayoutSummary.extend({ state: LayoutState });
export type Layout = z.infer<typeof Layout>;

export const LayoutName = z.string().trim().min(1).max(80);

export const CreateLayout = z.object({ name: LayoutName, state: LayoutState });
export const UpdateLayout = z
  .object({ name: LayoutName.optional(), state: LayoutState.optional(), version: z.number().int() })
  .refine((v) => v.name !== undefined || v.state !== undefined, 'Nothing to update');
