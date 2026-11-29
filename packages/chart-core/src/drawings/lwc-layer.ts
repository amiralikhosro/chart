import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { ProfileData } from '../profile-layer';
import { placeText, type TextFrame } from './draw-utils';
import { applyBoxHandle, boxCursor, boxHandlePx, boxHandles, type BoxHandle } from './box-handles';
import { suspendInteraction } from '../interaction';
import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitiveAxisView,
  Logical,
  PrimitiveHoveredItem,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import { paneContentElement } from '@tradingview/lwc-toolkit/dom/pane-element';
import { PluginBase } from '@tradingview/lwc-toolkit/plugin-base';
import type { Bar } from '@repo/types';
import type { Px, Rect } from './geometry';
import {
  DEFAULT_STYLE,
  type Drawing,
  type DrawingEvent,
  type DrawingPatch,
  type DrawingPoint,
  type DrawingStyle,
  type IntervalKind,
  type MagnetMode,
  type ToolId,
} from './model';
import { TimeMap } from './time-map';
import { TOOL_BY_ID } from './tools';
import { BRUSH_MAX_POINTS, BRUSH_STEP } from './tools-more';

const ANCHOR_RADIUS = 5;
const ANCHOR_HIT = 7;
const BODY_HIT = 5;
/** Weak magnet: how near (px) an O/H/L/C must be to attract the point. */
const MAGNET_PX = 16;

export interface LayerColors {
  up: string;
  down: string;
  text: string;
  labelBg: string;
  anchorFill: string;
}

interface Creating {
  tool: ToolId;
  points: DrawingPoint[];
  preview: DrawingPoint | null;
  /** Freehand stroke: the pointer that draws it and its last sampled pane position. */
  stroke?: { pointerId: number; last: Px };
}

/** Volume profile of the bars between two times: (from, to, rows, valueArea 0..1). */
export type ProfileProvider = (
  from: number,
  to: number,
  rows: number,
  valueArea: number,
) => ProfileData | null;

interface Drag {
  id: string;
  /** Box resize handle being dragged (rectangles, ranges), else null. */
  box: BoxHandle | null;
  /** Ctrl/⌘ + drag: the first move copies the drawing(s) and drags the copies. */
  copyOnMove: boolean;
  /** Other selected drawings moved along with a body drag (their points at the start). */
  group: { id: string; original: DrawingPoint[] }[];
  /** Anchor index, or null when moving the whole drawing. */
  anchor: number | null;
  pointerId: number;
  startLogical: number;
  startPrice: number;
  original: DrawingPoint[];
  moved: boolean;
}

let seq = 0;
const newId = () => `d${Date.now().toString(36)}${(seq++).toString(36)}`;

/**
 * All drawings of one chart, as a single series primitive on the price series:
 * rendering, hover cursor, creation (click per point with live preview) and dragging.
 * Pointer handling follows the official vertical-line plugin: listeners on the chart
 * element, chart scroll/scale suspended only while a gesture owns the pointer.
 */
export class DrawingLayer extends PluginBase {
  private drawings: Drawing[] = [];
  private bars: readonly Bar[] = [];
  /** Bars as displayed (e.g. Heikin Ashi), for the magnet. Defaults to `bars`. */
  private displayed: () => readonly Bar[] = () => this.bars;
  private map: TimeMap = new TimeMap([]);
  private mapKey = '';
  private tool: ToolId | null = null;
  private creating: Creating | null = null;
  private drag: Drag | null = null;
  private selected: string | null = null;
  /** Selected besides the primary (Shift-click, box, select all). */
  private extra = new Set<string>();
  /** Shift-drag on empty space: the selection box being drawn (pane px). */
  private box: { pointerId: number; from: Px; to: Px } | null = null;
  private magnet: MagnetMode = 'off';
  /** Ctrl/⌘ held on the last pointer event: the magnet is inverted while it is. */
  private invertMagnet = false;
  /** Where the next point would land (snap target), shown while a tool is active. */
  private hint: Px | null = null;
  /** Volume profile of a time range, computed by the app (fixed range profiles). */
  private profileProvider: ProfileProvider | null = null;
  private profileCache = new Map<string, { key: string; data: ProfileData | null }>();
  /** Bumped by every bar change, so profiles over the live bar recompute. */
  private barsRev = 0;
  /** Interval kind of the chart: drawings limited to other kinds are skipped. */
  private intervalKind: IntervalKind | null = null;
  /** Where the press that placed a drawing's first point started (drag-to-create). */
  private pressAt: Px | null = null;
  private style: DrawingStyle = DEFAULT_STYLE;
  private colors: LayerColors;
  private readonly listeners = new Set<(e: DrawingEvent) => void>();
  private readonly views: IPrimitivePaneView[];
  private unsubscribe: (() => void)[] = [];
  private restoreHandlers: (() => void) | null = null;

  constructor(colors: LayerColors) {
    super();
    this.colors = colors;
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.draw(t) };
    this.views = [{ zOrder: (): PrimitivePaneViewZOrder => 'top', renderer: () => renderer }];
  }

  // ------------------------------------------------------------ lifecycle

  override attached(param: SeriesAttachedParameter<Time>): void {
    super.attached(param);
    const el = param.chart.chartElement();
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      capture = false,
    ) => {
      el.addEventListener(type, fn, capture);
      this.unsubscribe.push(() => el.removeEventListener(type, fn, capture));
    };
    // Capture phase: suspend chart scroll/scale before the chart's own handlers see the
    // press, so a drag on a drawing never also pans the chart.
    on('pointerdown', this.onPointerDown, true);
    on('pointermove', this.onPointerMove);
    on('pointerup', this.onPointerUp);
    on('pointercancel', this.onPointerUp);
    on('pointerleave', () => {
      if (this.hint) {
        this.hint = null;
        this.refresh();
      }
    });
    // Right-click: a menu for the drawing under the pointer, or for the chart at that price.
    on('contextmenu', (e) => {
      const p = this.panePoint(e);
      if (!p) return;
      e.preventDefault();
      if (this.creating) {
        this.cancel(); // right-click abandons a drawing in progress
        return;
      }
      const hit = this.tool ? null : this.hitAt(p);
      // Keep a multi-selection the drawing belongs to (the menu then acts on all of it).
      if (hit && !this.selectedIds().includes(hit.id)) this.select(hit.id);
      const at = this.toData(p, false);
      this.emit({
        type: 'context',
        id: hit?.id ?? null,
        clientX: e.clientX,
        clientY: e.clientY,
        price: at?.price ?? null,
        time: at?.time ?? null,
      });
    });
    // Double-click a drawing: ask the app to open its settings.
    on('dblclick', (e) => {
      if (this.tool) return;
      const p = this.panePoint(e);
      const hit = p && this.hitAt(p);
      if (!hit) {
        // Double-click on a bar itself: the app opens the series (candle) settings.
        if (p && this.onBar(p)) this.emit({ type: 'series-settings' });
        return;
      }
      this.select(hit.id);
      this.emit({ type: 'settings', id: hit.id });
    });
  }

  override detached(): void {
    this.endGesture();
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    super.detached();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private priceLabels: ISeriesPrimitiveAxisView[] = [];
  private timeLabels: ISeriesPrimitiveAxisView[] = [];
  /** Price span (min/max y) and time span (min/max x) of the drawing shown on the axes. */
  private axisSpan: {
    y: [number, number] | null;
    x: [number, number] | null;
    color: string;
  } | null = null;
  private readonly priceBandViews: IPrimitivePaneView[] = [
    { zOrder: () => 'bottom', renderer: () => ({ draw: (t) => this.drawAxisBand(t, 'price') }) },
  ];
  private readonly timeBandViews: IPrimitivePaneView[] = [
    { zOrder: () => 'bottom', renderer: () => ({ draw: (t) => this.drawAxisBand(t, 'time') }) },
  ];

  /**
   * Axis labels of the drawing being placed or the selected one: each point's price on the
   * price axis and its time on the time axis, plus a tinted band over the span it covers.
   */
  updateAllViews(): void {
    this.priceLabels = [];
    this.timeLabels = [];
    this.axisSpan = null;
    let points: DrawingPoint[] = [];
    let tool: ToolId | null = null;
    let color = this.style.color;
    if (this.creating) {
      points = [...this.creating.points, ...(this.creating.preview ? [this.creating.preview] : [])];
      tool = this.creating.tool;
    } else if (this.selected) {
      const d = this.drawings.find((x) => x.id === this.selected);
      if (d && !d.hidden) {
        points = d.points;
        tool = d.tool;
        color = d.style.color;
      }
    }
    // Freehand strokes have hundreds of points: no labels for those.
    if (!tool || !points.length || points.length > 8) return;
    let fmtPrice: (v: number) => string;
    let fmtTime: (t: number) => string;
    try {
      const pf = this.series.priceFormatter();
      fmtPrice = (v) => pf.format(v);
      const tf = this.chart.options().localization?.timeFormatter as
        ((t: number) => string) | undefined;
      fmtTime = (t) => (tf ? tf(t) : new Date(t * 1000).toISOString().slice(0, 16));
    } catch {
      return; // not attached
    }
    const showPrice = tool !== 'vertical-line';
    const showTime = tool !== 'horizontal-line';
    const ys: number[] = [];
    const xs: number[] = [];
    const seenP = new Set<number>();
    const seenT = new Set<number>();
    for (const p of points) {
      const px = this.toPx(p);
      if (!px) continue;
      if (showPrice && !seenP.has(p.price)) {
        seenP.add(p.price);
        ys.push(px.y);
        const y = px.y;
        const text = fmtPrice(p.price);
        this.priceLabels.push({
          coordinate: () => y,
          text: () => text,
          textColor: () => '#ffffff',
          backColor: () => color,
        });
      }
      if (showTime && !seenT.has(p.time)) {
        seenT.add(p.time);
        xs.push(px.x);
        const x = px.x;
        const text = fmtTime(p.time);
        this.timeLabels.push({
          coordinate: () => x,
          text: () => text,
          textColor: () => '#ffffff',
          backColor: () => color,
        });
      }
    }
    this.axisSpan = {
      y: ys.length > 1 ? [Math.min(...ys), Math.max(...ys)] : null,
      x: xs.length > 1 ? [Math.min(...xs), Math.max(...xs)] : null,
      color,
    };
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.priceLabels;
  }

  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.timeLabels;
  }

  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.priceBandViews;
  }

  timeAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.timeBandViews;
  }

  private drawAxisBand(target: CanvasRenderingTarget2D, axis: 'price' | 'time'): void {
    const span = this.axisSpan;
    const range = axis === 'price' ? span?.y : span?.x;
    if (!span || !range) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = span.color;
      if (axis === 'price') ctx.fillRect(0, range[0], mediaSize.width, range[1] - range[0]);
      else ctx.fillRect(range[0], 0, range[1] - range[0], mediaSize.height);
      ctx.restore();
    });
  }

  // ------------------------------------------------------------ public API

  onEvent(cb: (e: DrawingEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  setBars(bars: readonly Bar[]): void {
    this.bars = bars;
    this.barsRev++;
    this.refresh();
  }

  /** The last bar changed in place (live update). */
  barsChanged(): void {
    this.barsRev++;
  }

  setProfileProvider(provider: ProfileProvider | null): void {
    this.profileProvider = provider;
    this.profileCache.clear();
    this.refresh();
  }

  /** A drawing's profile lookup, cached on its range, settings and the bars it covers. */
  private profileFor(d: Drawing): (from: number, to: number) => ProfileData | null {
    return (from, to) => {
      const provider = this.profileProvider;
      if (!provider) return null;
      const rows = Math.round(Math.min(200, Math.max(4, d.options?.profileRows ?? 24)));
      const va = Math.min(100, Math.max(10, d.options?.valueArea ?? 70)) / 100;
      const lastTime = this.bars.at(-1)?.time ?? Infinity;
      // Ranges over the live bar change with every tick; older ones only when history does.
      const rev = to >= lastTime ? `live${this.barsRev}` : `n${this.bars.length}`;
      const key = `${from}|${to}|${rows}|${va}|${rev}`;
      const hit = this.profileCache.get(d.id);
      if (hit?.key === key) return hit.data;
      const data = provider(from, to, rows, va);
      this.profileCache.set(d.id, { key, data });
      return data;
    };
  }

  /** Source of displayed bars for magnet snapping (computed lazily on snap only). */
  setDisplayedBars(source: (() => readonly Bar[]) | null): void {
    this.displayed = source ?? (() => this.bars);
  }

  setColors(colors: LayerColors): void {
    this.colors = colors;
    this.refresh();
  }

  setTool(tool: ToolId | null): void {
    this.tool = tool;
    this.hint = null;
    this.creating = null;
    if (tool) this.select(null);
    this.refresh();
  }

  setDefaultStyle(style: DrawingStyle): void {
    this.style = style;
  }

  setIntervalKind(kind: IntervalKind | null): void {
    this.intervalKind = kind;
    if (this.selected && !this.shown(this.drawings.find((d) => d.id === this.selected)))
      this.select(null);
    this.refresh();
  }

  /** Visible on this chart: not hidden, and (if limited) shown on this interval kind. */
  private shown(d: Drawing | undefined): d is Drawing {
    if (!d || d.hidden) return false;
    const on = d.options?.visibleOn;
    return !on || !this.intervalKind || on.includes(this.intervalKind);
  }

  setMagnet(mode: MagnetMode | boolean): void {
    this.magnet = mode === true ? 'strong' : mode === false ? 'off' : mode;
  }

  /** The magnet in effect now (Ctrl/⌘ inverts it: off ↔ strong). */
  private magnetNow(): MagnetMode {
    if (!this.invertMagnet) return this.magnet;
    return this.magnet === 'off' ? 'strong' : 'off';
  }

  setDrawings(drawings: readonly Drawing[]): void {
    this.drawings = drawings.map((d) => ({ ...d, points: [...d.points] }));
    this.creating = null;
    this.drag = null;
    for (const id of this.extra) if (!this.drawings.some((d) => d.id === id)) this.extra.delete(id);
    if (this.selected && !this.drawings.some((d) => d.id === this.selected)) this.select(null);
    this.refresh();
  }

  getDrawings(): Drawing[] {
    return this.drawings.map((d) => ({ ...d, points: [...d.points] }));
  }

  update(id: string, patch: DrawingPatch): void {
    const i = this.drawings.findIndex((d) => d.id === id);
    if (i < 0) return;
    this.drawings[i] = { ...this.drawings[i]!, ...patch };
    this.changed();
  }

  remove(id: string): void {
    const before = this.drawings.length;
    this.drawings = this.drawings.filter((d) => d.id !== id);
    if (this.drawings.length === before) return;
    this.extra.delete(id);
    if (this.selected === id) this.select(null);
    this.changed();
  }

  /** Every selected drawing, primary first. */
  selectedIds(): string[] {
    return this.selected ? [this.selected, ...this.extra] : [];
  }

  /** Select these drawings (the first is the primary), e.g. from the drawing list. */
  selectIds(ids: readonly string[]): void {
    this.setSelection(ids.filter((id) => this.drawings.some((d) => d.id === id)));
  }

  /** Select every visible drawing (Ctrl/⌘+A). */
  selectAll(): void {
    const ids = this.drawings.filter((d) => this.shown(d)).map((d) => d.id);
    this.setSelection(ids);
  }

  /** Delete every selected drawing that isn't locked, as one change. */
  removeSelected(): void {
    const ids = new Set(this.selectedIds());
    const keep = this.drawings.filter((d) => !ids.has(d.id) || d.locked);
    if (keep.length === this.drawings.length) return;
    this.drawings = keep;
    this.extra.clear();
    this.select(null);
    this.changed();
  }

  /** Escape: abandon a drawing in progress, else clear the selection. */
  cancel(): void {
    if (this.creating) this.creating = null;
    else this.select(null);
    this.refresh();
  }

  selectedId(): string | null {
    return this.selected;
  }

  /** Select a drawing from outside the chart (e.g. the drawing list); null clears. */
  selectDrawing(id: string | null): void {
    if (id !== null && !this.drawings.some((d) => d.id === id)) return;
    this.select(id);
  }

  // ------------------------------------------------------------ hover (chart API)

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    if (this.tool) return { cursorStyle: 'crosshair', externalId: 'drawing-tool', zOrder: 'top' };
    const hit = this.hitAt({ x, y });
    if (!hit) return null;
    const d = this.drawings.find((x) => x.id === hit.id);
    let cursor = d?.locked ? 'pointer' : hit.anchor !== null ? 'grab' : 'move';
    if (hit.box && d) {
      const [a, b] = d.points.map((q) => this.toPx(q));
      if (a && b) cursor = boxCursor(hit.box, a, b);
    }
    return { cursorStyle: cursor, externalId: `drawing:${hit.id}`, zOrder: 'top' };
  }

  // ------------------------------------------------------------ coordinates

  private timeMap(): TimeMap {
    const n = this.bars.length;
    const key = `${n}:${this.bars[0]?.time}:${this.bars[n - 1]?.time}`;
    if (key !== this.mapKey) {
      this.map = new TimeMap(this.bars.map((b) => b.time));
      this.mapKey = key;
    }
    return this.map;
  }

  private priceToY = (price: number): number | null => this.series.priceToCoordinate(price);

  /** Pane x of a time (between or beyond bars too), or null before the series is ready. */
  timeToX(time: number): number | null {
    try {
      return this.toPx({ time, price: 0 }, true)?.x ?? null;
    } catch {
      return null; // not attached
    }
  }

  private toPx(p: DrawingPoint, xOnly = false): Px | null {
    const logical = this.timeMap().timeToLogical(p.time);
    if (logical === null) return null;
    // logicalToCoordinate only handles whole indices (a fractional one lands at the pane's
    // left edge), so interpolate between the neighbouring slots: a 16:00 point on a daily
    // chart sits 2/3 of the way to the next bar.
    const ts = this.chart.timeScale();
    const lo = Math.floor(logical);
    const x0 = ts.logicalToCoordinate(lo as Logical);
    const frac = logical - lo;
    const x1 = frac === 0 ? x0 : ts.logicalToCoordinate((lo + 1) as Logical);
    const x = x0 === null || x1 === null ? null : x0 + (x1 - x0) * frac;
    const y = xOnly ? 0 : this.series.priceToCoordinate(p.price);
    return x === null || y === null ? null : { x, y };
  }

  /** Whether a pane point is on a displayed bar (between its low and high, a few px slack). */
  private onBar(px: Px): boolean {
    const logical = this.chart.timeScale().coordinateToLogical(px.x);
    if (logical === null) return false;
    const i = this.timeMap().barIndex(logical);
    const bar = i === null ? undefined : this.displayed()[i];
    if (!bar) return false;
    const hi = this.series.priceToCoordinate(bar.high);
    const lo = this.series.priceToCoordinate(bar.low);
    if (hi === null || lo === null) return false;
    const SLACK = 6;
    return px.y >= Math.min(hi, lo) - SLACK && px.y <= Math.max(hi, lo) + SLACK;
  }

  private toData(px: Px, snap: boolean): DrawingPoint | null {
    const logical = this.chart.timeScale().coordinateToLogical(px.x);
    if (logical === null) return null;
    const map = this.timeMap();
    const time = map.logicalToTime(logical);
    let price: number | null = this.series.coordinateToPrice(px.y);
    if (time === null || price === null) return null;
    const mode = this.magnetNow();
    if (snap && mode !== 'off') {
      const i = map.barIndex(logical);
      const bar = i === null ? undefined : this.displayed()[i];
      if (bar) {
        let best: number | null = null;
        let bestDist = mode === 'strong' ? Infinity : MAGNET_PX;
        for (const v of [bar.open, bar.high, bar.low, bar.close]) {
          const y = this.series.priceToCoordinate(v);
          if (y !== null && Math.abs(y - px.y) <= bestDist) {
            bestDist = Math.abs(y - px.y);
            best = v;
          }
        }
        if (best !== null) price = best;
      }
    }
    return { time, price };
  }

  private paneRect(): Rect {
    return {
      left: 0,
      top: 0,
      right: this.chart.timeScale().width(),
      bottom: this.series.getPane().getHeight(),
    };
  }

  /** Pointer position relative to the price pane, or null outside it. */
  private panePoint(e: MouseEvent): Px | null {
    const el = paneContentElement(this.series.getPane());
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    return p.x >= 0 && p.y >= 0 && p.x <= this.chart.timeScale().width() && p.y <= r.height
      ? p
      : null;
  }

  /** A press inside the chart's plot area but in a pane other than the price series'. */
  private outsidePricePane(e: PointerEvent): boolean {
    const el = paneContentElement(this.series.getPane());
    const chartEl = this.chart.chartElement();
    if (!el) return false;
    const c = chartEl.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const inPlot = e.clientX >= c.left && e.clientX <= c.left + this.chart.timeScale().width();
    return inPlot && (e.clientY > r.bottom || e.clientY < r.top) && e.clientY < c.bottom - 28;
  }

  // ------------------------------------------------------------ hit testing

  private hitAt(p: Px): { id: string; anchor: number | null; box?: BoxHandle } | null {
    const rect = this.paneRect();
    const sel = this.drawings.find((d) => d.id === this.selected);
    const selDef = sel && TOOL_BY_ID.get(sel.tool);
    if (sel && !sel.locked && selDef?.box) {
      // Box tools: corner and edge-midpoint handles resize (the opposite side stays).
      const [a, b] = sel.points.map((q) => this.toPx(q));
      if (a && b) {
        const box = boxHandles(selDef.box).find((h) => {
          const q = boxHandlePx(h, a, b);
          return Math.hypot(q.x - p.x, q.y - p.y) <= ANCHOR_HIT;
        });
        if (box) return { id: sel.id, anchor: null, box };
      }
    } else if (sel && !sel.locked && selDef?.anchors !== false) {
      const pts = sel.points.map((q) => this.toPx(q));
      const anchor = pts.findIndex(
        (q) => q !== null && Math.hypot(q.x - p.x, q.y - p.y) <= ANCHOR_HIT,
      );
      if (anchor >= 0) return { id: sel.id, anchor };
    }
    // Topmost (last drawn) first.
    for (let i = this.drawings.length - 1; i >= 0; i--) {
      const d = this.drawings[i]!;
      if (!this.shown(d)) continue;
      const pts = d.points.map((q) => this.toPx(q));
      if (pts.some((q) => q === null)) continue;
      const def = TOOL_BY_ID.get(d.tool);
      if (
        def?.hit({
          pts: pts as Px[],
          p,
          rect,
          tol: BODY_HIT,
          drawing: d,
          data: d.points,
          priceToY: this.priceToY,
          profile: this.profileFor(d),
        })
      )
        return { id: d.id, anchor: null };
    }
    return null;
  }

  // ------------------------------------------------------------ pointer handling

  private onPointerDown = (e: PointerEvent): void => {
    if (!e.isPrimary || e.button !== 0 || this.drag) return;
    this.invertMagnet = e.ctrlKey || e.metaKey;
    const p = this.panePoint(e);
    if (!p) {
      // Points are prices: a press in another pane (volume, indicators) can't place one.
      if (this.tool && this.outsidePricePane(e))
        this.emit({ type: 'notice', message: 'Place drawing points on the price chart' });
      return;
    }

    if (this.tool) {
      const point = this.toData(p, true);
      if (!point) return;
      this.suspendChart();
      const def = TOOL_BY_ID.get(this.tool)!;
      if (def.freehand) {
        this.chart.chartElement().setPointerCapture?.(e.pointerId);
        this.creating = {
          tool: this.tool,
          points: [point],
          preview: null,
          stroke: { pointerId: e.pointerId, last: p },
        };
        this.refresh();
        return;
      }
      this.pressAt = p;
      const creating = this.creating ?? { tool: this.tool, points: [], preview: null };
      creating.points.push(point);
      this.creating = creating;
      if (creating.points.length >= def.clicks)
        this.finishCreation(def.complete?.(creating.points) ?? creating.points);
      this.refresh();
      return;
    }

    const hit = this.hitAt(p);
    if (!hit) {
      if (e.shiftKey) {
        // Shift-drag on empty space: a selection box.
        this.suspendChart();
        this.chart.chartElement().setPointerCapture?.(e.pointerId);
        this.box = { pointerId: e.pointerId, from: p, to: p };
        return;
      }
      if (this.selected) this.select(null);
      return;
    }
    if (e.shiftKey) {
      this.toggleSelected(hit.id);
      return;
    }
    // A press on a drawing that is part of a multi-selection keeps the selection (to move
    // all of them); otherwise it selects just that drawing.
    const inGroup = this.extra.size > 0 && this.selectedIds().includes(hit.id);
    if (inGroup && hit.id !== this.selected) {
      this.extra.delete(hit.id);
      if (this.selected) this.extra.add(this.selected);
      this.selected = hit.id;
      this.emitSelect();
    } else if (!inGroup) this.setSelection([hit.id]);
    const d = this.drawings.find((x) => x.id === hit.id)!;
    // Ctrl/⌘ + drag on a drawing's body duplicates it (a locked one too: the copy is free).
    const copy = (e.ctrlKey || e.metaKey) && hit.anchor === null && !hit.box;
    if (d.locked && !copy) return;
    const logical = this.chart.timeScale().coordinateToLogical(p.x);
    const price = this.series.coordinateToPrice(p.y);
    if (logical === null || price === null) return;
    this.suspendChart();
    this.chart.chartElement().setPointerCapture?.(e.pointerId);
    this.drag = {
      id: d.id,
      anchor: hit.anchor,
      pointerId: e.pointerId,
      startLogical: logical,
      startPrice: price,
      original: d.points.map((q) => ({ ...q })),
      box: hit.box ?? null,
      copyOnMove: copy,
      group:
        hit.anchor === null && !hit.box
          ? this.drawings
              .filter((x) => this.extra.has(x.id) && (copy || !x.locked))
              .map((x) => ({ id: x.id, original: x.points.map((q) => ({ ...q })) }))
          : [],
      moved: false,
    };
  };

  private onPointerMove = (e: PointerEvent): void => {
    this.invertMagnet = e.ctrlKey || e.metaKey;
    // With a tool active, show where a click would put the point (the magnet's pick).
    if (this.tool && !this.creating?.stroke) {
      const p = this.panePoint(e);
      const point = p && this.toData(p, true);
      const hint = point ? this.toPx(point) : null;
      if (hint?.x !== this.hint?.x || hint?.y !== this.hint?.y) {
        this.hint = hint;
        if (!this.creating) this.refresh();
      }
    }
    const stroke = this.creating?.stroke;
    if (stroke) {
      if (e.pointerId !== stroke.pointerId) return;
      const p = this.panePoint(e);
      if (!p || Math.hypot(p.x - stroke.last.x, p.y - stroke.last.y) < BRUSH_STEP) return;
      const point = this.toData(p, false);
      if (!point || this.creating!.points.length >= BRUSH_MAX_POINTS) return;
      this.creating!.points.push(point);
      stroke.last = p;
      this.refresh();
      return;
    }
    if (this.creating) {
      const p = this.panePoint(e);
      const point = p && this.toData(p, true);
      if (point) {
        this.creating.preview = point;
        this.refresh();
      }
      return;
    }
    if (this.box && e.pointerId === this.box.pointerId) {
      const p = this.panePoint(e);
      if (p) {
        this.box.to = p;
        this.refresh();
      }
      return;
    }
    const drag = this.drag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const el = paneContentElement(this.series.getPane());
    if (!el) return;
    const r = el.getBoundingClientRect();
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    if (drag.copyOnMove && !drag.moved) {
      // First move of a Ctrl/⌘ drag: copies take the drag, the originals stay put.
      const ids = new Map<string, string>();
      for (const id of [drag.id, ...drag.group.map((g) => g.id)]) {
        const src = this.drawings.find((x) => x.id === id);
        if (!src) continue;
        const dup: Drawing = {
          ...structuredClone(src),
          id: newId(),
          locked: false,
          hidden: false,
        };
        this.drawings.push(dup);
        ids.set(id, dup.id);
      }
      drag.id = ids.get(drag.id) ?? drag.id;
      for (const g of drag.group) g.id = ids.get(g.id) ?? g.id;
      this.setSelection([drag.id, ...drag.group.map((g) => g.id)]);
    }
    const di = this.drawings.findIndex((x) => x.id === drag.id);
    if (di < 0) return;
    const d = this.drawings[di]!;
    const def = TOOL_BY_ID.get(d.tool);
    let points: DrawingPoint[];
    if (drag.box) {
      const point = this.toData(p, true);
      if (!point) return;
      points = applyBoxHandle(drag.original, drag.box, point);
    } else if (drag.anchor !== null) {
      const point = this.toData(p, true);
      if (!point) return;
      points = drag.original.map((q, k) => (k === drag.anchor ? point : q));
      points = def?.constrain?.(points, drag.anchor) ?? points;
    } else {
      const logical = this.chart.timeScale().coordinateToLogical(p.x);
      const price = this.series.coordinateToPrice(p.y);
      if (logical === null || price === null) return;
      // Whole bars only, so points stay on bar slots.
      const dl = Math.round(logical - drag.startLogical);
      const dp = price - drag.startPrice;
      const map = this.timeMap();
      const shift = (orig: DrawingPoint[]) =>
        orig.map((q) => {
          const l = map.timeToLogical(q.time);
          // Keep each point's offset within its slot (brush samples lie between bars).
          const time = l === null ? q.time : (map.logicalToTime(l + dl) ?? q.time);
          return { time, price: q.price + dp };
        });
      points = shift(drag.original);
      for (const g of drag.group) {
        const k = this.drawings.findIndex((x) => x.id === g.id);
        if (k >= 0) this.drawings[k] = { ...this.drawings[k]!, points: shift(g.original) };
      }
    }
    this.drawings[di] = { ...d, points };
    drag.moved = true;
    this.refresh();
  };

  private onPointerUp = (e: PointerEvent): void => {
    const box = this.box;
    if (box && e.pointerId === box.pointerId) {
      this.chart.chartElement().releasePointerCapture?.(e.pointerId);
      this.box = null;
      this.resumeChart();
      const x0 = Math.min(box.from.x, box.to.x);
      const x1 = Math.max(box.from.x, box.to.x);
      const y0 = Math.min(box.from.y, box.to.y);
      const y1 = Math.max(box.from.y, box.to.y);
      if (x1 - x0 < 3 && y1 - y0 < 3) {
        this.refresh();
        return; // a plain Shift-click on empty space
      }
      // Drawings with any point inside the box join the selection.
      const inside = this.drawings
        .filter((d) => this.shown(d))
        .filter((d) =>
          d.points.some((q) => {
            const px = this.toPx(q);
            return px !== null && px.x >= x0 && px.x <= x1 && px.y >= y0 && px.y <= y1;
          }),
        )
        .map((d) => d.id);
      this.setSelection([...new Set([...this.selectedIds(), ...inside])]);
      this.refresh();
      return;
    }
    if (this.drag && e.pointerId === this.drag.pointerId) {
      const moved = this.drag.moved;
      this.chart.chartElement().releasePointerCapture?.(e.pointerId);
      this.drag = null;
      this.resumeChart();
      if (moved) this.changed();
      return;
    }
    const stroke = this.creating?.stroke;
    if (stroke && e.pointerId === stroke.pointerId) {
      this.chart.chartElement().releasePointerCapture?.(e.pointerId);
      if (this.creating!.points.length >= 2) this.finishCreation(this.creating!.points);
      else this.endGesture();
      this.refresh();
      return;
    }
    // Press-drag-release places a two-point drawing in one gesture (as well as click, click).
    const press = this.pressAt;
    this.pressAt = null;
    if (this.creating && !this.creating.stroke && press && this.creating.points.length === 1) {
      const def = TOOL_BY_ID.get(this.creating.tool);
      const up = this.panePoint(e);
      if (def?.clicks === 2 && up && Math.hypot(up.x - press.x, up.y - press.y) > 6) {
        const point = this.toData(up, true);
        if (point) {
          this.creating.points.push(point);
          this.finishCreation(def.complete?.(this.creating.points) ?? this.creating.points);
          this.refresh();
          return;
        }
      }
    }
    // Only the press that places a point is kept from the chart. Between clicks the chart
    // scrolls, zooms and scales as usual (wheel, axis drags), so a drawing can span more
    // than one screen; the preview point follows the pointer.
    this.resumeChart();
  };

  private finishCreation(points: DrawingPoint[]): void {
    const tool = this.creating!.tool;
    const drawing: Drawing = { id: newId(), tool, points, style: { ...this.style } };
    const text = TOOL_BY_ID.get(tool)?.defaultText;
    if (text !== undefined) drawing.text = text;
    this.drawings.push(drawing);
    this.creating = null;
    this.resumeChart();
    this.select(drawing.id);
    this.changed();
    this.emit({ type: 'tool-finished', id: drawing.id });
  }

  private suspendChart(): void {
    this.restoreHandlers ??= suspendInteraction(this.chart);
  }

  private resumeChart(): void {
    this.restoreHandlers?.();
    this.restoreHandlers = null;
  }

  private endGesture(): void {
    this.drag = null;
    this.creating = null;
    this.resumeChart();
  }

  // ------------------------------------------------------------ events

  /** Single selection (null clears everything). */
  private select(id: string | null): void {
    if (this.selected === id && this.extra.size === 0) return;
    this.selected = id;
    this.extra.clear();
    this.emitSelect();
  }

  /** Replace the selection; the first id is the primary. */
  private setSelection(ids: string[]): void {
    this.selected = ids[0] ?? null;
    this.extra = new Set(ids.slice(1));
    this.emitSelect();
  }

  /** Shift-click: add a drawing to the selection, or take it out. */
  private toggleSelected(id: string): void {
    const ids = this.selectedIds();
    this.setSelection(ids.includes(id) ? ids.filter((x) => x !== id) : [id, ...ids]);
  }

  private emitSelect(): void {
    this.emit({ type: 'select', id: this.selected, ids: this.selectedIds() });
    this.refresh();
  }

  private changed(): void {
    this.emit({ type: 'change', drawings: this.getDrawings() });
    this.refresh();
  }

  private emit(e: DrawingEvent): void {
    for (const l of this.listeners) l(e);
  }

  private refresh(): void {
    try {
      this.requestUpdate();
    } catch {
      // Not attached yet.
    }
  }

  // ------------------------------------------------------------ rendering

  private draw(target: CanvasRenderingTarget2D): void {
    const rect = this.paneRect();
    const fmt = this.series.priceFormatter();
    const map = this.timeMap();
    const barsBetween = (a: DrawingPoint, b: DrawingPoint) => {
      const la = map.timeToLogical(a.time);
      const lb = map.timeToLogical(b.time);
      return la === null || lb === null ? 0 : Math.round(lb - la);
    };
    const items: {
      d: Pick<Drawing, 'tool' | 'text' | 'id' | 'options'>;
      points: DrawingPoint[];
      style: DrawingStyle;
    }[] = [];
    for (const d of this.drawings)
      if (this.shown(d)) items.push({ d, points: d.points, style: d.style });
    if (this.creating) {
      const points = [
        ...this.creating.points,
        ...(this.creating.preview ? [this.creating.preview] : []),
      ];
      const def = TOOL_BY_ID.get(this.creating.tool);
      const full =
        points.length >= (def?.clicks ?? 0) ? (def?.complete?.(points) ?? points) : points;
      items.push({ d: { id: '', tool: this.creating.tool }, points: full, style: this.style });
    }

    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.left, rect.top, rect.right, rect.bottom);
      ctx.clip();
      for (const { d, points, style } of items) {
        const def = TOOL_BY_ID.get(d.tool);
        const pts = points.map((q) => this.toPx(q));
        if (!def || pts.some((q) => q === null)) continue;
        ctx.save();
        def.draw({
          ctx,
          pts: pts as Px[],
          data: points,
          rect,
          style,
          drawing: d,
          formatPrice: (v) => fmt.format(v),
          barsBetween,
          priceToY: this.priceToY,
          colors: this.colors,
          profile: d.id ? this.profileFor(d as Drawing) : undefined,
        });
        ctx.restore();
        if (d.text && def.defaultText === undefined)
          this.drawNote(ctx, d.tool, pts as Px[], d.text, style, d.options, rect);
        if (d.id && (d.id === this.selected || this.extra.has(d.id))) {
          const [pa, pb] = pts as Px[];
          if (def.box && pa && pb)
            this.drawAnchors(
              ctx,
              boxHandles(def.box).map((h) => boxHandlePx(h, pa, pb)),
              style.color,
            );
          else if (def.anchors !== false) this.drawAnchors(ctx, pts as Px[], style.color);
        }
      }
      // Shift-drag selection box.
      if (this.box) {
        const { from, to } = this.box;
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = this.colors.text;
        ctx.fillStyle = 'rgba(128, 160, 255, 0.08)';
        const x = Math.min(from.x, to.x);
        const y = Math.min(from.y, to.y);
        const w = Math.abs(to.x - from.x);
        const h = Math.abs(to.y - from.y);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x + 0.5, y + 0.5, w, h);
        ctx.restore();
      }
      // While placing a point: change from the first point, next to the pointer.
      const c = this.creating;
      if (c && !c.stroke && c.preview && c.points[0]) {
        const from = c.points[0];
        const to = c.preview;
        const at = this.toPx(to);
        if (at) {
          const diff = to.price - from.price;
          const pct = from.price ? (diff / from.price) * 100 : 0;
          const text = `${diff >= 0 ? '+' : '−'}${fmt.format(Math.abs(diff))} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${barsBetween(from, to)} bars`;
          ctx.save();
          ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
          const w = ctx.measureText(text).width + 10;
          const x = Math.min(at.x + 12, rect.right - w - 2);
          const y = Math.max(at.y - 26, rect.top + 2);
          ctx.fillStyle = this.colors.labelBg;
          ctx.fillRect(x, y, w, 18);
          ctx.fillStyle = this.colors.text;
          ctx.textBaseline = 'middle';
          ctx.fillText(text, x + 5, y + 9);
          ctx.restore();
        }
      }
      // Snap target of the active tool: a ring where the next point will land.
      if (this.tool && this.hint) {
        ctx.setLineDash([]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = this.style.color;
        ctx.fillStyle = this.colors.anchorFill;
        ctx.beginPath();
        ctx.arc(this.hint.x, this.hint.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    });
  }

  /**
   * A note on a non-text drawing: above the middle of its first two points (lines,
   * shapes), or beside its only point; kept inside the pane.
   */
  private drawNote(
    ctx: CanvasRenderingContext2D,
    tool: ToolId,
    pts: Px[],
    text: string,
    style: DrawingStyle,
    options: Drawing['options'],
    rect: Rect,
  ): void {
    const [a] = pts;
    if (!a) return;
    const size = Math.min(48, Math.max(8, options?.fontSize ?? 12));
    const lines = text.split('\n').slice(0, 6);
    // The frame the text aligns against: a box's inside, a line (horizontal lines span the
    // pane), one point, or the bounds of a many-point drawing (outside its own labels).
    const def = TOOL_BY_ID.get(tool);
    let frame: TextFrame;
    let framePts: Px[] = pts;
    if (def?.box) frame = 'box';
    else if (tool === 'horizontal-line' || tool === 'horizontal-ray') {
      frame = 'segment';
      framePts = [
        { x: tool === 'horizontal-ray' ? a.x : rect.left, y: a.y },
        { x: rect.right - 4, y: a.y },
      ];
    } else if (pts.length === 1 || tool === 'vertical-line') frame = 'point';
    else if (pts.length === 2) frame = 'segment';
    else frame = 'outer';
    const at = placeText(
      frame,
      framePts,
      options?.textAlign ?? 'center',
      options?.textVAlign ?? 'top',
      size,
      lines.length,
    );
    if (!at) return;
    ctx.save();
    ctx.setLineDash([]);
    ctx.font = `${size}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = at.align;
    // Keep the block on screen.
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const startX = at.align === 'left' ? at.x : at.align === 'right' ? at.x - w : at.x - w / 2;
    const dx = Math.min(Math.max(startX, rect.left + 4), rect.right - w - 4) - startX;
    const y0 = Math.max(rect.top + size / 2, at.y);
    ctx.fillStyle = options?.textColor ?? style.color;
    lines.forEach((line, i) => ctx.fillText(line, at.x + dx, y0 + i * size * 1.25));
    ctx.restore();
  }

  private drawAnchors(ctx: CanvasRenderingContext2D, pts: Px[], color: string): void {
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = color;
    ctx.fillStyle = this.colors.anchorFill;
    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, ANCHOR_RADIUS, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}
