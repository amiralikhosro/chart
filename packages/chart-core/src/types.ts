import type { Bar } from '@repo/types';
import type {
  Drawing,
  DrawingEvent,
  DrawingPatch,
  DrawingStyle,
  IntervalKind,
  MagnetMode,
  ToolDefaults,
  ToolId,
} from './drawings/model';
import type { ProfileData } from './profile-layer';

/**
 * How the price series is drawn. The brick kinds (`renko` … `range`) are drawn as candles
 * of bars the app has already transformed (time-independent: see apps/web lib/bricks).
 */
export type SeriesKind =
  | 'candles'
  | 'bars'
  | 'line'
  | 'area'
  | 'heikin-ashi'
  | 'hollow-candles'
  | 'line-markers'
  | 'step-line'
  | 'baseline'
  | 'columns'
  | 'renko'
  | 'line-break'
  | 'kagi'
  | 'pnf'
  | 'range';

/** All theme colors must be rgb()/rgba()/hex — resolve CSS tokens (e.g. oklch) before passing. */
/**
 * User overrides of the price series' look (absent = theme default). Colors must be resolved
 * (rgba/hex) like the theme's.
 */
export interface SeriesStyle {
  upColor?: string;
  downColor?: string;
  /** Candles: draw bodies (off = wicks/borders only). */
  bodyVisible?: boolean;
  borderVisible?: boolean;
  wickVisible?: boolean;
  /** Line/area/step/columns/baseline-less kinds. */
  lineColor?: string;
  lineWidth?: 1 | 2 | 3 | 4;
}

export interface ChartTheme {
  background: string;
  text: string;
  grid: string;
  up: string;
  down: string;
  line: string;
  areaTop: string;
  areaBottom: string;
  /** Drawing labels and anchors. */
  labelBg: string;
  labelText: string;
  anchorFill: string;
  /** Volume profile rows: value area, outside it, point of control. */
  profileInside: string;
  profileOutside: string;
  profilePoc: string;
}

export interface ChartOptions {
  theme: ChartTheme;
  /** Formats axis/crosshair times; data is always UTC seconds. */
  timeZone?: string;
  /** Bar transform used by the 'heikin-ashi' kind (supplied by the indicator engine). */
  heikinAshi?: (bars: readonly Bar[]) => Bar[];
}

/** UNIX seconds, inclusive. */
export interface TimeRange {
  from: number;
  to: number;
}

export interface MarkerSpec {
  /** UNIX seconds of a bar in the series. */
  time: number;
  position: 'aboveBar' | 'belowBar' | 'inBar';
  shape: 'arrowUp' | 'arrowDown' | 'circle' | 'square';
  color: string;
  text?: string;
}

export interface PriceLineSpec {
  id: string;
  price: number;
  color: string;
  title: string;
  dashed?: boolean;
  lineWidth?: 1 | 2 | 3;
  /** The user can drag it vertically (e.g. a working order); see `onPriceLineDrag`. */
  draggable?: boolean;
}

export type ScaleMode = 'normal' | 'log' | 'percent' | 'indexed';

export interface ScaleOptions {
  mode: ScaleMode;
  invert: boolean;
}

export interface PriceLineDrag {
  id: string;
  price: number;
  /** `move` while dragging (the line already follows), `end` on release. */
  phase: 'move' | 'end';
}

export interface StudyLine {
  id: string;
  kind: 'line' | 'histogram' | 'area';
  color: string;
  /** One value per chart bar (same order); NaN renders as a gap. */
  values: ArrayLike<number>;
  /** Optional per-bar colors (histograms, e.g. volume up/down). */
  colors?: readonly string[];
  lineWidth?: 1 | 2 | 3 | 4;
}

/** Objects a script drew, in time/price space (times may lie past the last bar). */
export interface ScriptDrawings {
  lines: {
    t1: number;
    p1: number;
    t2: number;
    p2: number;
    color: string;
    width: number;
    style: 'solid' | 'dashed' | 'dotted';
    extend: 'none' | 'right' | 'both';
  }[];
  /** `{}` in the text is replaced with the formatted price. */
  labels: {
    t: number;
    p: number;
    text: string;
    color: string;
    position: 'above' | 'below' | 'center';
  }[];
  boxes: {
    t1: number;
    top: number;
    t2: number;
    bottom: number;
    color: string;
    /** Outline color (none when absent). */
    border?: string;
    /**
     * Vertical extent: its prices (default), the whole pane (zones), or a thin strip at the
     * bottom of the pane, stacked by `row` (timelines). Only `price` boxes autoscale.
     */
    span?: 'price' | 'pane' | 'strip';
    row?: number;
  }[];
}

export interface StudySpec {
  id: string;
  /** Overlay on the price pane, or a pane of its own below it. */
  pane: 'overlay' | 'separate';
  lines: StudyLine[];
  /** Horizontal guide levels (e.g. RSI 30/70), drawn on the first line. */
  levels?: { price: number; color: string }[];
  /** Axis/label number style: compact for volumes (1.2M, 340K), else `precision` decimals. */
  format?: 'price' | 'volume';
  /** Lines, labels and boxes drawn by a script. */
  drawings?: ScriptDrawings;
  precision?: number;
  /** Changes whenever the values change for a reason other than new bars (e.g. params). */
  revision?: string;
}

export type Unsubscribe = () => void;

/**
 * Renderer-agnostic chart API. App code depends on this, never on the
 * underlying library, so the renderer can be replaced (PLAN.md §3.1).
 */
export interface ChartCore {
  setSeriesKind(kind: SeriesKind): void;
  /** Interval kind of this chart, for drawings shown on some timeframes only. */
  setDrawingIntervalKind(kind: IntervalKind | null): void;
  /**
   * Volume profile of a time range for fixed range volume profile drawings (the app computes
   * it in the engine). `valueArea` is 0..1.
   */
  setProfileProvider(
    provider:
      ((from: number, to: number, rows: number, valueArea: number) => ProfileData | null) | null,
  ): void;
  /** Grid lines (both shown by default). */
  setGrid(grid: { vert: boolean; horz: boolean }): void;
  /** Price range the main price scale shows now (null before data). */
  visiblePriceRange(): { from: number; to: number } | null;
  /** Overrides of the price series' colors and parts (empty = theme defaults). */
  setSeriesStyle(style: SeriesStyle): void;
  /** Back to the default view: latest bars, price scale on auto. */
  resetView(): void;
  /**
   * Every price scale back to auto, dropping a zoom or pan made by hand. Call it when the
   * chart switches symbol: a range picked for one price level hides any other.
   */
  resetScales(): void;
  /** Time zone of the time axis and crosshair ('local' or an IANA zone like 'UTC'). */
  setTimeZone(zone: string): void;
  /** Countdown to the current bar's close on the price axis; `closeOf(barOpenTime)` → close
   * time (UNIX s); null hides it. */
  setBarCountdown(closeOf: ((barTime: number) => number) | null): void;
  /** Replace the full history. Bars must be ascending and unique by time. */
  setBars(bars: readonly Bar[]): void;
  /** Prepend older history while keeping the visible range where the user left it. */
  prependBars(bars: readonly Bar[]): void;
  /** Update the last bar or append a new one (realtime). Older bars are ignored. */
  updateBar(bar: Bar): void;
  /** Drop the oldest `count` bars, shifting the viewport so the visible window stays put. */
  dropOldestBars(count: number): void;
  setPricePrecision(precision: number): void;
  setTheme(theme: ChartTheme): void;
  fitContent(): void;
  /** Called when fewer than `threshold` bars remain left of the viewport (history paging). */
  onNearStart(callback: () => void, threshold?: number): Unsubscribe;
  /** Bar under the crosshair, or null when the pointer leaves the chart. */
  onCrosshairBar(callback: (bar: Bar | null) => void): Unsubscribe;
  /**
   * Create or update a study. Values must align with the chart's current bars; when only
   * the last bar changed, only the last point is patched.
   */
  setStudy(spec: StudySpec): void;
  removeStudy(id: string): void;

  // Drawings (price pane). Points are in time/price space, so they survive interval changes.
  /** Active drawing tool; null returns to the cursor. */
  setDrawingTool(tool: ToolId | null): void;
  /** Replace all drawings (e.g. on symbol change); clears the selection. */
  setDrawings(drawings: readonly Drawing[]): void;
  updateDrawing(id: string, patch: DrawingPatch): void;
  deleteDrawing(id: string): void;
  /** Abandon a drawing in progress, else clear the selection. */
  cancelDrawing(): void;
  /** Enter: end an open-ended drawing in progress (a path) once it has two points. */
  finishDrawing(): void;
  selectedDrawing(): string | null;
  /** Select a drawing (emits a 'select' event); null clears the selection. */
  selectDrawing(id: string | null): void;
  /** Every selected drawing (Shift-click / Shift-drag box / select all), primary first. */
  selectedDrawings(): string[];
  selectAllDrawings(): void;
  /** Select these drawings, the first being the primary (Objects panel selections). */
  setSelectedDrawings(ids: readonly string[]): void;
  /** Delete the selected drawings (locked ones stay), as one change. */
  deleteSelectedDrawings(): void;
  setDrawingStyle(style: DrawingStyle): void;
  /** Style/options new drawings of a tool start with (e.g. a saved Fib preset). */
  setToolDefaults(defaults: ToolDefaults): void;
  /** Magnet for drawing points (`true` = strong, `false` = off). */
  setMagnet(mode: MagnetMode | boolean): void;
  onDrawingEvent(callback: (e: DrawingEvent) => void): Unsubscribe;
  // Multi-chart sync. Only user-caused changes are reported, so syncing two charts can't
  // loop; programmatic changes (setBars, prepend, the setters below) are not echoed.
  /** Time under the user's crosshair (null when it leaves the chart). */
  onCrosshairTime(callback: (time: number | null) => void): Unsubscribe;
  /** Shows the crosshair at the bar containing `time` (null clears it). */
  setCrosshairTime(time: number | null): void;
  onVisibleTimeRangeChange(callback: (range: TimeRange) => void): Unsubscribe;
  setVisibleTimeRange(range: TimeRange): void;
  /** Visible-range volume profile (null hides it). */
  setVolumeProfile(profile: ProfileData | null): void;
  /** Range of bar indices currently on screen (clamped to the data). */
  visibleBarRange(): { from: number; to: number } | null;
  /** Fires on every visible-range change, user or programmatic. */
  onVisibleBarsChange(callback: () => void): Unsubscribe;
  /** Time of the bar under a viewport point in the price pane (null outside it / no data). */
  timeAtClient(clientX: number, clientY: number): number | null;

  // Compare: other symbols as lines; the price scale switches to percent while any exist.
  setCompare(id: string, bars: readonly Bar[], color: string): void;
  prependCompare(id: string, bars: readonly Bar[]): void;
  updateCompare(id: string, bar: Bar): void;
  removeCompare(id: string): void;
  /** Markers on the price series (e.g. strategy entries/exits). Replaces all. */
  setMarkers(markers: readonly MarkerSpec[]): void;
  /** Labeled horizontal price lines on the price axis (e.g. alert levels). Replaces all. */
  setPriceLines(lines: readonly PriceLineSpec[]): void;
  /**
   * Price scale: normal, logarithmic, percent or indexed to 100 (from the first visible
   * bar), optionally inverted. Comparing symbols forces percent until they are removed.
   */
  setScale(scale: ScaleOptions): void;
  /** PNG of the whole chart (all panes and scales). */
  snapshot(): Promise<Blob | null>;
  /** Drags of `draggable` price lines. A line keeps its dragged price until the next setPriceLines. */
  onPriceLineDrag(callback: (e: PriceLineDrag) => void): Unsubscribe;
  destroy(): void;
}
