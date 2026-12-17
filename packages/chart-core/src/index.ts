import { CanvasChart } from './canvas-chart';
import type { ChartCore, ChartOptions } from './types';

export type {
  Drawing,
  DrawingEvent,
  DrawingPatch,
  DrawingPoint,
  DrawingStyle,
  ToolId,
} from './drawings/model';
export { DEFAULT_STYLE, TOOL_IDS } from './drawings/model';
export type {
  DrawingLevel,
  DrawingOptions,
  IntervalKind,
  MagnetMode,
  ToolDefaults,
} from './drawings/model';
export { INTERVAL_KINDS } from './drawings/model';
export type { ProfileData } from './profile-layer';
export {
  TOOLS,
  TOOL_GROUPS,
  effectiveExtension,
  toolCapabilities,
  type ToolCapabilities,
  type ToolGroup,
} from './drawings/tools';
export { FRVP_DEFAULTS } from './drawings/frvp';
export {
  backgroundOf,
  defaultFillOpacity,
  mainColorOf,
  mainColorPatch,
  type ThemeColors,
} from './drawings/colors';
export { DEFAULT_RISK_PERCENT, formatAmount, positionSizing } from './drawings/draw-utils';
export { TimeMap } from './drawings/time-map';
export type {
  ChartCore,
  ChartOptions,
  ChartTheme,
  SeriesStyle,
  MarkerSpec,
  PriceLineDrag,
  ScaleMode,
  ScaleOptions,
  ScriptDrawings,
  PriceLineSpec,
  SeriesKind,
  StudyLine,
  StudySpec,
  TimeRange,
  Unsubscribe,
} from './types';

/** Factory so callers never construct a concrete renderer. Browser-only. */
export function createChartCore(container: HTMLElement, options: ChartOptions): ChartCore {
  return new CanvasChart(container, options);
}
