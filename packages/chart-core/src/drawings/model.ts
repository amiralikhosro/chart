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

export interface Drawing {
  id: string;
  tool: ToolId;
  points: DrawingPoint[];
  style: DrawingStyle;
  /** Text tool content. */
  text?: string;
  /** Selectable but not movable. */
  locked?: boolean;
  hidden?: boolean;
}

export type DrawingPatch = Partial<
  Pick<Drawing, 'style' | 'text' | 'locked' | 'hidden' | 'points'>
>;

export type DrawingEvent =
  /** The drawing list changed (created, edited, moved, deleted). */
  | { type: 'change'; drawings: Drawing[] }
  | { type: 'select'; id: string | null }
  /** The active tool finished a drawing (the UI usually returns to the cursor). */
  | { type: 'tool-finished'; id: string };

export const DEFAULT_STYLE: DrawingStyle = { color: '#2f8cf0', width: 2, dash: 'solid' };
