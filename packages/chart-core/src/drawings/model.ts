/** A point in data space: survives interval switches and scrolling. */
export interface DrawingPoint {
  /** UNIX seconds (may lie between bars, or beyond the last bar). */
  time: number;
  price: number;
}

export interface DrawingStyle {
  color: string;
  width: 1 | 2 | 3 | 4;
  dash: 'solid' | 'dashed' | 'dotted';
  /** Line / stroke alpha 0–1 (default 1). Fill uses `options.fillOpacity` separately. */
  opacity?: number;
}

export const TOOL_IDS = [
  'trend-line',
  'path',
  'ray',
  'extended-line',
  'arrow',
  'horizontal-line',
  'horizontal-ray',
  'vertical-line',
  'cross-line',
  'rectangle',
  'parallel-channel',
  'fib-retracement',
  'price-range',
  'date-range',
  'date-price-range',
  'long-position',
  'short-position',
  'text',
  'trend-angle',
  'info-line',
  'pitchfork',
  'schiff-pitchfork',
  'modified-schiff-pitchfork',
  'ellipse',
  'circle',
  'triangle',
  'brush',
  'highlighter',
  'fib-extension',
  'fib-channel',
  'fib-fan',
  'fib-time-zone',
  'fib-circles',
  'gann-box',
  'gann-fan',
  'xabcd',
  'abcd',
  'head-shoulders',
  'triangle-pattern',
  'three-drives',
  'elliott-impulse',
  'elliott-correction',
  'elliott-triangle',
  'elliott-combo',
  'callout',
  'price-label',
  'arrow-up',
  'arrow-down',
  'flag',
  'fixed-range-volume-profile',
] as const;

export type ToolId = (typeof TOOL_IDS)[number];

/**
 * Magnet: `strong` snaps every point to the nearest open/high/low/close of the bar under the
 * pointer; `weak` only when the pointer is near one. Holding Ctrl/⌘ inverts it while drawing.
 */
export type MagnetMode = 'off' | 'weak' | 'strong';

/** One level of a Fibonacci/Gann tool (value is the ratio, e.g. 0.618). */
export interface DrawingLevel {
  value: number;
  enabled: boolean;
  /** Line color; the drawing's color when absent. Also the color of the band it fills. */
  color?: string;
  /**
   * Fill the band between this level and the next lower one (Fib/Gann background). Absent
   * follows the drawing's `showFill`, so drawings saved before per-level fills keep their look.
   */
  fill?: boolean;
}

/** Per-drawing settings beyond the line style; every field optional (tool defaults apply). */
export interface DrawingOptions {
  /** Shapes, channels, ranges, pitchforks: fill color (drawing color when absent) and alpha. */
  fillColor?: string;
  fillOpacity?: number;
  /** Long/short positions: zone colors (the theme's up/down colors when absent). */
  targetColor?: string;
  stopColor?: string;
  /** Line and Fib tools: continue past the left/right point (overrides the tool's default). */
  extendLeft?: boolean;
  extendRight?: boolean;
  /** Price/level/measure labels (on by default). */
  showLabels?: boolean;
  /**
   * Prices in labels (level prices, horizontal line price, range/position prices); on by
   * default. Drawings saved before this existed follow `showLabels`.
   */
  showPrices?: boolean;
  /**
   * The drawing's point prices on the price scale; on by default. Drawings saved before this
   * existed follow `showPrices` (see `axisPricesOn`).
   */
  showAxisPrices?: boolean;
  /**
   * Fibonacci tools: default for every level's background band (off by default; a level's own
   * `fill` wins). The band takes the level's color and `fillOpacity`.
   */
  showFill?: boolean;
  /** Text and callout tools. */
  fontSize?: number;
  textColor?: string;
  /** Text opacity 0..1; unset follows the line opacity (`DrawingStyle.opacity`). */
  textOpacity?: number;
  /** Fibonacci/Gann tools: replaces the default levels. */
  levels?: DrawingLevel[];
  /** Fixed range volume profile: price rows, value area %, profile width (% of range). */
  profileRows?: number;
  valueArea?: number;
  profileWidth?: number;
  /** Fixed range volume profile: which side of the range the bars grow from (left default). */
  profileSide?: 'left' | 'right';
  /** Fixed range volume profile: POC line and VAH/VAL lines (both on by default). */
  showPoc?: boolean;
  showValueArea?: boolean;
  /** Fixed range volume profile: POC line color (the theme's down color when absent). */
  pocColor?: string;
  /** Fib retracement/extension: levels as ratios of log prices (log-scale charts). */
  logLevels?: boolean;
  /** Fib tools: level 0 at the first point instead of the second (flips the scale). */
  fibReverse?: boolean;
  /** Fib retracement/extension: the dotted trend line between the points (on by default). */
  showTrendLine?: boolean;
  /** Fib tools: level labels as percentages (61.8%) instead of ratios (0.618). */
  levelsAsPercent?: boolean;
  /**
   * Long/short positions: account size, risk per trade (% of the account) and an optional
   * fixed quantity. Position sizing is shown once `accountSize` is set; the quantity is
   * derived from the risk and the entry→stop distance unless `quantity` overrides it.
   */
  accountSize?: number;
  riskPercent?: number;
  quantity?: number;
  /** Note/text placement: along the drawing (or around a text point), and above/on/below. */
  textAlign?: 'left' | 'center' | 'right';
  textVAlign?: 'top' | 'middle' | 'bottom';
  /** Interval kinds the drawing shows on; all when absent. */
  visibleOn?: IntervalKind[];
}

/** What new drawings of a tool start with (a saved preset); absent parts use the defaults. */
export type ToolDefaults = Partial<
  Record<ToolId, { style?: DrawingStyle; options?: DrawingOptions; text?: string }>
>;

/** Interval kinds for per-timeframe drawing visibility. */
export const INTERVAL_KINDS = ['minutes', 'hours', 'days', 'weeks', 'months'] as const;
export type IntervalKind = (typeof INTERVAL_KINDS)[number];

export interface Drawing {
  id: string;
  tool: ToolId;
  points: DrawingPoint[];
  style: DrawingStyle;
  /** Text of text tools; on every other tool a note shown beside the drawing. */
  text?: string;
  /** Name in the Objects list (the tool's name when absent). */
  name?: string;
  /** Group in the Objects list (drawings sharing a group name are listed together). */
  group?: string;
  options?: DrawingOptions;
  /** Selectable but not movable. */
  locked?: boolean;
  hidden?: boolean;
}

export type DrawingPatch = Partial<
  Pick<Drawing, 'style' | 'text' | 'locked' | 'hidden' | 'points' | 'options' | 'name' | 'group'>
>;

export type DrawingEvent =
  /** The drawing list changed (created, edited, moved, deleted). */
  | { type: 'change'; drawings: Drawing[] }
  /** `id` is the primary selection (handles, properties); `ids` every selected drawing. */
  | { type: 'select'; id: string | null; ids: string[] }
  /** Something the user tried can't be done there (e.g. a point outside the price pane). */
  | { type: 'notice'; message: string }
  /** The active tool finished a drawing (the UI usually returns to the cursor). */
  | { type: 'tool-finished'; id: string }
  /** The user asked for a drawing's settings (double-click on it). */
  | { type: 'settings'; id: string }
  /** Double-click on a bar of the price series: open the series (candle) settings. */
  | { type: 'series-settings' }
  /**
   * Right-click: on a drawing (`id`), or on the empty chart (`id` null), with the viewport
   * position for a menu and the price/time under the pointer.
   */
  | {
      type: 'context';
      id: string | null;
      clientX: number;
      clientY: number;
      price: number | null;
      time: number | null;
    };

export const DEFAULT_STYLE: DrawingStyle = { color: '#2f8cf0', width: 2, dash: 'solid' };
