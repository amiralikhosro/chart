import type { PriceFormatter } from './format';

/** A tag on an axis: price axis (coordinate = y in the pane) or time axis (x in the plot). */
export interface AxisLabel {
  coordinate: number;
  text: string;
  color: string;
  textColor?: string;
  /**
   * Keep this tag at its exact coordinate when axis tags are packed. Drawing levels use
   * this so a crowded / collapsed price scale never nudges the label off the line.
   */
  pinned?: boolean;
}

/** The chart as primitives see it. Coordinates are CSS px relative to the plot area. */
export interface ChartApi {
  /** Root element: pointer listeners go here. */
  readonly element: HTMLElement;
  plotWidth(): number;
  /** x of a (fractional) logical bar index. */
  logicalToX(logical: number): number;
  xToLogical(x: number): number;
  /** Crosshair-style label of a time (in the chart's time zone). */
  formatTime(time: number): string;
  requestRedraw(): void;
  /** Turns pan/zoom off while a gesture of ours owns the pointer; returns the release. */
  suspendInteraction(): () => void;
}

/** One pane (price pane or a study pane) and its price scale. */
export interface PaneApi {
  height(): number;
  /** Viewport rectangle of the plot area of this pane. */
  clientRect(): DOMRect;
  /** y of a price on this pane's scale (null before the scale has a range). */
  priceToY(price: number): number | null;
  yToPrice(y: number): number | null;
  formatter(): PriceFormatter;
}

/**
 * Something drawn on a pane besides the series: drawings, profiles, script objects.
 * All hooks are optional; draw calls get a context in CSS px, clipped to the pane.
 */
export interface Primitive {
  attached?(chart: ChartApi, pane: PaneApi): void;
  detached?(): void;
  /** Called once per frame before anything draws (compute labels here). */
  beforeDraw?(): void;
  /** Behind the series. */
  drawBackground?(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  /** Above the series. */
  draw?(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  priceLabels?(): readonly AxisLabel[];
  timeLabels?(): readonly AxisLabel[];
  /** Behind the labels on this pane's price axis (e.g. a highlighted span). */
  drawPriceAxis?(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  drawTimeAxis?(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  /** Price extremes to keep in view between two logical indices. */
  autoscale?(from: number, to: number): { min: number; max: number } | null;
  /** Cursor for the pointer at a plot point, or null when the primitive isn't under it. */
  hitTest?(x: number, y: number): string | null;
}
