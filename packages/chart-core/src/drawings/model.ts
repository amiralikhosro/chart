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
}

export interface Drawing {
  id: string;
  tool: ToolId;
  points: DrawingPoint[];
  style: DrawingStyle;
  /** Text tool content. */
  text?: string;
  options?: DrawingOptions;
  /** Selectable but not movable. */
  locked?: boolean;
  hidden?: boolean;
}

export type DrawingPatch = Partial<
  Pick<Drawing, 'style' | 'text' | 'locked' | 'hidden' | 'points' | 'options'>
>;

export type DrawingEvent =
  /** The drawing list changed (created, edited, moved, deleted). */
  | { type: 'change'; drawings: Drawing[] }
  | { type: 'select'; id: string | null }
  /** The active tool finished a drawing (the UI usually returns to the cursor). */
  | { type: 'tool-finished'; id: string }
  /** The user asked for a drawing's settings (double-click on it). */
  | { type: 'settings'; id: string };

export const DEFAULT_STYLE: DrawingStyle = { color: '#2f8cf0', width: 2, dash: 'solid' };
