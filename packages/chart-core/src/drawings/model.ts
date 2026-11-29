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
}

export const TOOL_IDS = [
  'trend-line',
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
  /** Line color; the drawing's color when absent. */
  color?: string;
}

/** Per-drawing settings beyond the line style; every field optional (tool defaults apply). */
export interface DrawingOptions {
  /** Shapes, channels, ranges, pitchforks: fill color (drawing color when absent) and alpha. */
  fillColor?: string;
  fillOpacity?: number;
  /** Line tools: continue past the left/right point (overrides the tool's default). */
  extendLeft?: boolean;
  extendRight?: boolean;
  /** Price/level/measure labels (on by default). */
  showLabels?: boolean;
  /** Text and callout tools. */
  fontSize?: number;
  textColor?: string;
  /** Fibonacci/Gann tools: replaces the default levels. */
  levels?: DrawingLevel[];
  /** Fixed range volume profile: price rows, value area %, profile width (% of range). */
  profileRows?: number;
  valueArea?: number;
  profileWidth?: number;
  /** Fib retracement/extension: levels as ratios of log prices (log-scale charts). */
  logLevels?: boolean;
  /** Note/text placement: along the drawing (or around a text point), and above/on/below. */
  textAlign?: 'left' | 'center' | 'right';
  textVAlign?: 'top' | 'middle' | 'bottom';
  /** Interval kinds the drawing shows on; all when absent. */
  visibleOn?: IntervalKind[];
}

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
