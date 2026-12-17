import type { Drawing, DrawingOptions, ToolId } from './model';
import { FRVP_DEFAULTS } from './frvp';
import { HIGHLIGHTER_OPACITY } from './tools-more';
import { toolCapabilities } from './tools';

/** What the color controls need to know about a drawing. */
export type Colored = Pick<Drawing, 'tool' | 'style' | 'options'>;
/** The theme's up/down colors, which some tools use until they get their own. */
export interface ThemeColors {
  up: string;
  down: string;
}

/** Opacity of the background while the drawing doesn't set one (what the tools draw). */
const FILL_OPACITY: Partial<Record<ToolId, number>> = {
  'parallel-channel': 0.1,
  pitchfork: 0.08,
  'schiff-pitchfork': 0.08,
  'modified-schiff-pitchfork': 0.08,
  'gann-box': 0.06,
  'fib-retracement': 0.1,
  'fib-extension': 0.1,
  'fib-channel': 0.1,
  'price-range': 0.15,
  'date-range': 0.15,
  'date-price-range': 0.15,
  'long-position': 0.18,
  'short-position': 0.18,
  highlighter: HIGHLIGHTER_OPACITY,
  'fixed-range-volume-profile': FRVP_DEFAULTS.valueAreaOpacity,
  callout: 1,
  'price-label': 1,
  'arrow-up': 1,
  'arrow-down': 1,
  flag: 1,
};
const RANGES = new Set<ToolId>(['price-range', 'date-range', 'date-price-range']);

export const defaultFillOpacity = (tool: ToolId): number => FILL_OPACITY[tool] ?? 0.12;

/** The color the main control shows: the line or border, or a one-color tool's ink. */
export function mainColorOf(d: Colored, theme: ThemeColors): string {
  if (!toolCapabilities(d.tool).singleColor) return d.style.color;
  if (d.options?.fillColor) return d.options.fillColor;
  return d.tool === 'arrow-up' ? theme.up : d.tool === 'arrow-down' ? theme.down : d.style.color;
}

/**
 * Sets the main color so that it always shows: one-color tools are painted with their fill,
 * and Fib/Gann levels with a color of their own would hide the new one. The background is a
 * separate choice: one that was following the border keeps the color it had.
 */
export function mainColorPatch(d: Colored, color: string): Pick<Drawing, 'style' | 'options'> {
  const caps = toolCapabilities(d.tool);
  const options: DrawingOptions = { ...d.options };
  if (caps.singleColor) options.fillColor = color;
  else if (caps.fillColor && !RANGES.has(d.tool)) options.fillColor ??= d.style.color;
  if (options.levels) options.levels = options.levels.map(({ color: _own, ...level }) => level);
  return { style: { ...d.style, color }, options };
}

/** The background color drawn now (a range is green or red by its direction until set). */
export function backgroundOf(d: Pick<Drawing, 'points'> & Colored, theme: ThemeColors): string {
  if (d.options?.fillColor) return d.options.fillColor;
  if (!RANGES.has(d.tool)) return d.style.color;
  const [a, b] = d.points;
  return a && b && b.price < a.price ? theme.down : theme.up;
}
