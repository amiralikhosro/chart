import { percentFormatter, type PriceFormatter } from './format';
import {
  PriceScale,
  fromScaleSpace,
  priceTicks,
  toScaleSpace,
  type ScaleMode,
} from './price-scale';
import { renderMarkers, renderSeries, Series, type RenderCtx, type SeriesType } from './series';
import { Holds } from '../interaction';
import { TimeFormat, pickTicks, tickWeight, type TimeParts } from './time-format';
import { DEFAULT_RIGHT_OFFSET, DEFAULT_SPACING, TimeScale, clamp } from './time-scale';
import type { AxisLabel, ChartApi, PaneApi, Primitive } from './types';
import { chartFont, setChartFontFamily } from '../font';

export interface EngineColors {
  background: string;
  text: string;
  grid: string;
  /** Crosshair lines and their axis tags. */
  crosshair: string;
  crosshairLabel: string;
  crosshairLabelText: string;
}

const TIME_AXIS_H = 28;
const SEPARATOR = 1;
/** Pointer slack around a pane separator for resizing. */
const SEPARATOR_HIT = 4;
const MIN_PANE_H = 40;
const LABEL_H = 18;
const MIN_AXIS_W = 56;
/** Least distance (px) between two time labels. */
const TICK_GAP = 90;
/** Stretch factor of the price pane; study panes are sized relative to it. */
export const MAIN_STRETCH = 2;

/** Pan/zoom state the user can change, compared each frame to report range changes. */
interface Cross {
  x: number;
  y: number;
  pane: Pane | null;
  /** The user's own pointer (not a crosshair synced from another chart). */
  user: boolean;
}

interface ViewKey {
  spacing: number;
  rightOffset: number;
  count: number;
}

type Drag =
  | {
      kind: 'pan';
      pointerId: number;
      pane: Pane;
      startX: number;
      startY: number;
      startOffset: number;
      lastX: number;
      lastT: number;
      velocity: number;
    }
  | { kind: 'price-axis'; pointerId: number; pane: Pane; startY: number; lastY: number }
  | { kind: 'time-axis'; pointerId: number; startX: number; startSpacing: number; anchor: number }
  | { kind: 'separator'; pointerId: number; index: number; startY: number; heights: number[] };

/** A pane: its series, primitives and price scale. */
export class Pane implements PaneApi {
  readonly series: Series[] = [];
  readonly primitives: Primitive[] = [];
  readonly scale: PriceScale;
  /** Relative height (the price pane is MAIN_STRETCH). */
  stretch: number;
  top = 0;
  /** Format of a pane without series (e.g. a script that only draws). */
  fallbackFormat: PriceFormatter | null = null;
  private bases = new Map<Series, number>();

  constructor(
    private readonly engine: ChartEngine,
    stretch: number,
    main: boolean,
  ) {
    this.stretch = stretch;
    this.scale = new PriceScale(main ? { top: 0.12, bottom: 0.08 } : { top: 0.1, bottom: 0.08 });
  }

  height(): number {
    return this.scale.height;
  }

  clientRect(): DOMRect {
    const r = this.engine.element.getBoundingClientRect();
    return new DOMRect(r.left, r.top + this.top, this.engine.plotWidth(), this.scale.height);
  }

  /** Percent/indexed scales measure every series from its first visible value. */
  baseOf(s: Series | undefined): number {
    return (s && this.bases.get(s)) ?? NaN;
  }

  setBases(from: number): void {
    this.bases.clear();
    if (this.scale.mode !== 'percent' && this.scale.mode !== 'indexed') return;
    for (const s of this.series) {
      const start = Math.max(0, Math.ceil(from));
      let base = NaN;
      for (let i = start; i < s.length; i++) {
        if (Number.isFinite(s.close[i]!)) {
          base = s.close[i]!;
          break;
        }
      }
      // Scrolled past the data: keep measuring from the last value.
      if (!Number.isFinite(base)) {
        const k = s.lastIndex();
        if (k >= 0) base = s.close[k]!;
      }
      this.bases.set(s, base);
    }
  }

  /** Scale mode in effect: percent/indexed need a base, else the pane falls back to linear. */
  effectiveMode(): ScaleMode {
    const m = this.scale.mode;
    if ((m === 'percent' || m === 'indexed') && !Number.isFinite(this.baseOf(this.series[0])))
      return 'normal';
    return m;
  }

  yOf(s: Series | undefined, price: number): number {
    return this.scale.toY(toScaleSpace(this.effectiveMode(), price, this.baseOf(s)));
  }

  priceToY(price: number): number | null {
    if (!this.scale.range) return null;
    const y = this.yOf(this.series[0], price);
    return Number.isFinite(y) ? y : null;
  }

  yToPrice(y: number): number | null {
    if (!this.scale.range) return null;
    const v = fromScaleSpace(
      this.effectiveMode(),
      this.scale.fromY(y),
      this.baseOf(this.series[0]),
    );
    return Number.isFinite(v) ? v : null;
  }

  formatter(): PriceFormatter {
    return this.series[0]?.format ?? this.fallbackFormat ?? this.engine.defaultFormat;
  }
}

/**
 * Our chart renderer: panes stacked over one time axis, each with a right price scale, drawn
 * on two canvases (scene + crosshair overlay) and redrawn at most once per frame.
 */
export class ChartEngine implements ChartApi {
  readonly element: HTMLElement;
  readonly time = new TimeScale();
  readonly panes: Pane[] = [];
  /** Bar times (UTC s); the logical index of bar i is i. */
  private times: number[] = [];
  private step = 60;
  private readonly scene: HTMLCanvasElement;
  private readonly overlay: HTMLCanvasElement;
  private readonly observer: ResizeObserver;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private axisW = MIN_AXIS_W;
  private colors: EngineColors;
  private font = chartFont(12);
  private fmt: TimeFormat;
  private grid = { vert: true, horz: true };
  private frame = 0;
  private overlayFrame = 0;
  private destroyed = false;
  private readonly holds = new Holds();
  private drag: Drag | null = null;
  private kinetic = 0;
  private readonly touches = new Map<number, { x: number; y: number }>();
  private pinch: { dist: number; spacing: number; midX: number } | null = null;
  /** Crosshair in root coordinates; `user` when the pointer put it there. */
  private cross: Cross | null = null;
  /** A programmatic crosshair sits on a bar and a price, not on a pixel: see `placeCross`. */
  private crossAt: {
    index: number;
    time: number | undefined;
    price: number | undefined;
  } | null = null;
  private pendingVisible: { from: number; to: number } | null = null;
  private lastView: ViewKey = { spacing: 0, rightOffset: 0, count: 0 };
  private userMoved = false;
  private lastCrossIndex: number | null | undefined = undefined;
  private readonly rangeListeners = new Set<(user: boolean) => void>();
  private readonly crossListeners = new Set<(index: number | null, user: boolean) => void>();
  readonly defaultFormat: PriceFormatter = {
    format: (v) => (Number.isFinite(v) ? v.toFixed(2) : ''),
  };
  /** Second line under the price series' last-value tag (bar countdown). */
  lastValueNote: (() => string | null) | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor(container: HTMLElement, colors: EngineColors, timeZone = 'local') {
    this.colors = colors;
    this.fmt = new TimeFormat(timeZone);
    const root = document.createElement('div');
    root.style.cssText =
      'position:relative;width:100%;height:100%;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;';
    this.scene = document.createElement('canvas');
    this.overlay = document.createElement('canvas');
    for (const c of [this.scene, this.overlay]) {
      c.style.cssText = 'position:absolute;left:0;top:0;display:block;';
      root.appendChild(c);
    }
    this.overlay.style.pointerEvents = 'none';
    container.appendChild(root);
    this.element = root;
    const family = getComputedStyle(container).fontFamily;
    if (family) {
      setChartFontFamily(family);
      this.font = chartFont(12);
    }
    this.panes.push(new Pane(this, MAIN_STRETCH, true));
    this.observer = new ResizeObserver(() => this.invalidate());
    this.observer.observe(container);
    this.bindInput();
    this.invalidate();
  }

  // ------------------------------------------------------------------ ChartApi

  plotWidth(): number {
    return Math.max(0, this.width - this.axisW);
  }

  logicalToX(logical: number): number {
    return this.time.toX(logical);
  }

  xToLogical(x: number): number {
    return this.time.toLogical(x);
  }

  formatTime(time: number): string {
    return this.fmt.full(time, this.step);
  }

  requestRedraw(): void {
    this.invalidate();
  }

  suspendInteraction(): () => void {
    this.stopKinetic();
    return this.holds.hold();
  }

  private get suspended(): boolean {
    return this.holds.active;
  }

  // ------------------------------------------------------------------ setup

  setColors(colors: EngineColors): void {
    this.colors = colors;
    this.invalidate();
  }

  setGrid(grid: { vert: boolean; horz: boolean }): void {
    this.grid = { ...grid };
    this.invalidate();
  }

  /** Throws on an unknown zone (the caller keeps the current one). */
  setTimeZone(zone: string): void {
    this.fmt = new TimeFormat(zone);
    this.invalidate();
  }

  get mainPane(): Pane {
    return this.panes[0]!;
  }

  addPane(stretch: number): Pane {
    const p = new Pane(this, stretch, false);
    this.panes.push(p);
    this.invalidate();
    return p;
  }

  removePane(pane: Pane): void {
    const i = this.panes.indexOf(pane);
    if (i <= 0) return;
    for (const prim of pane.primitives) prim.detached?.();
    this.panes.splice(i, 1);
    if (this.cross?.pane === pane) this.cross = this.crossAt = null;
    this.invalidate();
  }

  addSeries(
    pane: Pane,
    type: SeriesType,
    options: ConstructorParameters<typeof Series>[1] = {},
  ): Series {
    const s = new Series(type, options);
    pane.series.push(s);
    this.invalidate();
    return s;
  }

  /** Put a series first on its pane (it then defines the pane's scale base and format). */
  moveSeriesFirst(pane: Pane, s: Series): void {
    const i = pane.series.indexOf(s);
    if (i > 0) {
      pane.series.splice(i, 1);
      pane.series.unshift(s);
    }
  }

  removeSeries(s: Series): void {
    for (const p of this.panes) {
      const i = p.series.indexOf(s);
      if (i >= 0) p.series.splice(i, 1);
    }
    this.invalidate();
  }

  attach(pane: Pane, prim: Primitive): void {
    pane.primitives.push(prim);
    prim.attached?.(this, pane);
    this.invalidate();
  }

  detach(pane: Pane, prim: Primitive): void {
    const i = pane.primitives.indexOf(prim);
    if (i < 0) return;
    pane.primitives.splice(i, 1);
    prim.detached?.();
    this.invalidate();
  }

  // ------------------------------------------------------------------ data & view

  /**
   * New bar times. `shift` = how many bars were added (+) or dropped (−) at the start: the
   * view keeps showing the same bars. Without it the view stays anchored to the right edge.
   */
  setTimes(times: readonly number[]): void {
    this.times = [...times];
    this.time.count = this.times.length;
    this.step = medianStep(this.times);
    this.invalidate();
  }

  /** Append or replace the last time (live bars). */
  setLastTime(time: number): void {
    const n = this.times.length;
    if (n && this.times[n - 1] === time) return;
    this.times.push(time);
    this.time.append();
    if (this.times.length < 3) this.step = medianStep(this.times);
    this.invalidate();
  }

  barTimes(): readonly number[] {
    return this.times;
  }

  barStep(): number {
    return this.step;
  }

  setVisibleLogical(from: number, to: number): void {
    this.layout();
    // Not laid out yet (hidden / zero-size container): apply once there is a width.
    if (this.time.width <= 0) this.pendingVisible = { from, to };
    else this.time.setVisible({ from, to });
    this.invalidate();
  }

  visibleLogical(): { from: number; to: number } | null {
    if (this.times.length === 0 || this.time.width <= 0) return null;
    return this.time.visible();
  }

  resetTimeScale(): void {
    this.time.spacing = DEFAULT_SPACING;
    this.time.rightOffset = DEFAULT_RIGHT_OFFSET;
    this.time.clampOffset();
    this.invalidate();
  }

  setAutoScale(pane: Pane, on: boolean): void {
    pane.scale.autoScale = on;
    this.invalidate();
  }

  /** Every pane back to auto with no range: other data (a new symbol) is coming. */
  resetScales(): void {
    for (const pane of this.panes) pane.scale.reset();
    this.invalidate();
  }

  /** Crosshair at a bar (programmatic, e.g. synced from another chart); null clears. */
  setCrosshairIndex(index: number | null, price?: number): void {
    if (index === null) {
      this.crossAt = null;
      if (this.cross && !this.cross.user) this.cross = null;
      else if (this.cross) return;
      this.invalidateOverlay();
      return;
    }
    if (this.cross?.user) return; // the user's own pointer wins
    this.crossAt = { index, time: this.times[index], price };
    this.placeCross();
    this.invalidateOverlay();
  }

  /** Keeps a programmatic crosshair on its bar while the chart scrolls, zooms or grows. */
  private placeCross(): void {
    if (!this.crossAt || this.cross?.user) return;
    const { time, price } = this.crossAt;
    // Older history was loaded, or old bars dropped: the same bar has another index now.
    if (time !== undefined && this.times[this.crossAt.index] !== time) {
      const index = this.times.indexOf(time);
      if (index < 0) {
        this.crossAt = this.cross = null;
        return;
      }
      this.crossAt.index = index;
    }
    const { index } = this.crossAt;
    const pane = this.mainPane;
    const y = price !== undefined ? (pane.priceToY(price) ?? NaN) : NaN;
    this.cross = {
      x: this.time.toX(index),
      y: Number.isFinite(y) ? pane.top + y : NaN,
      pane: Number.isFinite(y) ? pane : null,
      user: false,
    };
  }

  onRangeChange(cb: (user: boolean) => void): () => void {
    this.rangeListeners.add(cb);
    return () => this.rangeListeners.delete(cb);
  }

  onCrosshair(cb: (index: number | null, user: boolean) => void): () => void {
    this.crossListeners.add(cb);
    return () => this.crossListeners.delete(cb);
  }

  /** Which pane holds a viewport point (plot area only). */
  paneAtClient(clientX: number, clientY: number): { pane: Pane; x: number; y: number } | null {
    const r = this.element.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    if (x < 0 || x > this.plotWidth()) return null;
    for (const p of this.panes) {
      if (y >= p.top && y <= p.top + p.scale.height) return { pane: p, x, y: y - p.top };
    }
    return null;
  }

  snapshot(): Promise<Blob | null> {
    this.renderNow();
    return new Promise((resolve) => this.scene.toBlob((b) => resolve(b), 'image/png'));
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.overlayFrame);
    this.stopKinetic();
    this.observer.disconnect();
    for (const off of this.cleanup) off();
    for (const p of this.panes) for (const prim of p.primitives) prim.detached?.();
    this.rangeListeners.clear();
    this.crossListeners.clear();
    this.element.remove();
  }

  // ------------------------------------------------------------------ frame scheduling

  invalidate(): void {
    if (this.destroyed || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.renderNow();
    });
  }

  private invalidateOverlay(): void {
    if (this.destroyed || this.overlayFrame || this.frame) return;
    this.overlayFrame = requestAnimationFrame(() => {
      this.overlayFrame = 0;
      this.drawOverlay();
    });
  }

  private renderNow(): void {
    if (this.destroyed) return;
    this.layout();
    this.drawScene();
    this.drawOverlay();
    this.reportView();
  }

  private reportView(): void {
    const v = {
      spacing: this.time.spacing,
      rightOffset: this.time.rightOffset,
      count: this.time.count,
    };
    const l = this.lastView;
    if (v.spacing === l.spacing && v.rightOffset === l.rightOffset && v.count === l.count) {
      this.userMoved = false;
      return;
    }
    this.lastView = v;
    const user = this.userMoved;
    this.userMoved = false;
    for (const cb of this.rangeListeners) cb(user);
  }

  // ------------------------------------------------------------------ layout

  private layout(): void {
    const parent = this.element.parentElement;
    const w = Math.floor(this.element.clientWidth || parent?.clientWidth || 0);
    const h = Math.floor(this.element.clientHeight || parent?.clientHeight || 0);
    const dpr = window.devicePixelRatio || 1;
    if (w !== this.width || h !== this.height || dpr !== this.dpr) {
      this.width = w;
      this.height = h;
      this.dpr = dpr;
      for (const c of [this.scene, this.overlay]) {
        c.width = Math.max(1, Math.round(w * dpr));
        c.height = Math.max(1, Math.round(h * dpr));
        c.style.width = `${w}px`;
        c.style.height = `${h}px`;
      }
    }
    const prevWidth = this.time.width;
    this.time.width = this.plotWidth();
    // Resizing keeps the right edge (and the bar spacing) where it was.
    if (prevWidth !== this.time.width) this.time.clampOffset();
    if (this.pendingVisible && this.time.width > 0) {
      this.time.setVisible(this.pendingVisible);
      this.pendingVisible = null;
    }
    const avail = Math.max(0, h - TIME_AXIS_H - SEPARATOR * (this.panes.length - 1));
    // Pane count for tests and tooling (the canvas itself has no DOM per pane).
    this.element.dataset.panes = String(this.panes.length);
    const total = this.panes.reduce((a, p) => a + p.stretch, 0) || 1;
    let top = 0;
    let used = 0;
    this.panes.forEach((p, i) => {
      const last = i === this.panes.length - 1;
      const ph = last ? avail - used : Math.round((avail * p.stretch) / total);
      p.top = top;
      p.scale.height = Math.max(0, ph);
      used += p.scale.height;
      top += p.scale.height + SEPARATOR;
    });
  }

  private visibleIndices(): { from: number; to: number; lFrom: number; lTo: number } {
    const v = this.time.visible();
    const n = this.times.length;
    return {
      from: Math.max(0, Math.floor(v.from)),
      to: Math.min(n - 1, Math.ceil(v.to)),
      lFrom: v.from,
      lTo: v.to,
    };
  }

  /** Autoscale each pane to its visible data and primitives. */
  private fitScales(): void {
    const { from, to, lFrom, lTo } = this.visibleIndices();
    for (const pane of this.panes) {
      pane.setBases(lFrom);
      if (!pane.scale.autoScale && pane.scale.range) continue;
      const mode = pane.effectiveMode();
      let min = Infinity;
      let max = -Infinity;
      const take = (s: Series | undefined, lo: number, hi: number) => {
        const a = toScaleSpace(mode, lo, pane.baseOf(s));
        const b = toScaleSpace(mode, hi, pane.baseOf(s));
        for (const v of [a, b]) {
          if (!Number.isFinite(v)) continue;
          if (v < min) min = v;
          if (v > max) max = v;
        }
      };
      for (const s of pane.series) {
        if (!s.options.visible && !s.options.lastValueVisible) continue;
        const e = s.extent(from, to);
        if (e) take(s, e.min, e.max);
      }
      for (const prim of pane.primitives) {
        const e = prim.autoscale?.(lFrom, lTo);
        if (e) take(pane.series[0], e.min, e.max);
      }
      if (min <= max) pane.scale.fit(min, max);
      else if (!pane.scale.range) pane.scale.range = { min: 0, max: 1 };
    }
  }

  // ------------------------------------------------------------------ drawing

  private drawScene(): void {
    const ctx = this.scene.getContext('2d');
    if (!ctx) return;
    const { dpr, width: W, height: H } = this;
    const plotW = this.plotWidth();
    this.fitScales();
    for (const p of this.panes) for (const prim of p.primitives) prim.beforeDraw?.();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = this.colors.background;
    ctx.fillRect(0, 0, W, H);
    ctx.font = this.font;

    const ticks = this.timeTicks();
    const { from, to } = this.visibleIndices();
    // Price-axis tags per pane, collected while drawing and laid out after.
    const axisWidths: number[] = [];

    for (const pane of this.panes) {
      const ph = pane.scale.height;
      if (ph <= 0) continue;
      ctx.save();
      ctx.translate(0, pane.top);
      ctx.beginPath();
      ctx.rect(0, 0, plotW, ph);
      ctx.clip();

      // Grid.
      ctx.fillStyle = this.colors.grid;
      const pt = this.paneTicks(pane);
      if (this.grid.horz)
        for (const t of pt) ctx.fillRect(0, Math.round(t.y * dpr) / dpr, plotW, 1 / dpr);
      if (this.grid.vert)
        for (const t of ticks) ctx.fillRect(Math.round(t.x * dpr) / dpr, 0, 1 / dpr, ph);

      for (const prim of pane.primitives) {
        if (!prim.drawBackground) continue;
        ctx.save();
        prim.drawBackground(ctx, plotW, ph);
        ctx.restore();
      }

      for (const s of pane.series) {
        const r: RenderCtx = {
          ctx,
          dpr,
          width: plotW,
          height: ph,
          from,
          to: Math.min(to, s.length - 1),
          spacing: this.time.spacing,
          originY: Math.round(pane.top * dpr),
          x: (i) => this.time.toX(i),
          y: (p) => pane.yOf(s, p),
        };
        ctx.save();
        renderSeries(s, r);
        renderMarkers(s, r, this.font);
        ctx.restore();
        this.drawSeriesLines(ctx, pane, s, plotW);
      }

      for (const prim of pane.primitives) {
        if (!prim.draw) continue;
        ctx.save();
        prim.draw(ctx, plotW, ph);
        ctx.restore();
      }
      ctx.restore();
      axisWidths.push(this.measureAxis(ctx, pane, pt));
    }

    // Separators.
    ctx.fillStyle = this.colors.grid;
    for (const p of this.panes.slice(1)) ctx.fillRect(0, p.top - SEPARATOR, W, SEPARATOR);

    // Price axes.
    ctx.fillStyle = this.colors.background;
    ctx.fillRect(plotW, 0, W - plotW, H);
    for (const pane of this.panes) this.drawPriceAxis(ctx, pane, plotW);
    ctx.fillStyle = this.colors.grid;
    ctx.fillRect(Math.round(plotW * dpr) / dpr, 0, 1 / dpr, H - TIME_AXIS_H);

    // Time axis.
    this.drawTimeAxis(ctx, ticks, plotW);

    // Settle the axis width for the next frame (grow at once, shrink with some hysteresis).
    const want = Math.max(MIN_AXIS_W, ...axisWidths);
    if (want > this.axisW || want < this.axisW - 8) {
      this.axisW = want;
      this.invalidate();
    }
  }

  /** Price lines and the last-value line of a series (inside the pane). */
  private drawSeriesLines(
    ctx: CanvasRenderingContext2D,
    pane: Pane,
    s: Series,
    plotW: number,
  ): void {
    const dpr = this.dpr;
    const line = (y: number, color: string, width: number, dash: number[]) => {
      if (!Number.isFinite(y)) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      const yy = (Math.round(y * dpr) + (width % 2 ? 0.5 : 0)) / dpr;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(plotW, yy);
      ctx.stroke();
      ctx.restore();
    };
    if (s.options.lastPriceLine) {
      const i = s.lastIndex();
      if (i >= 0) line(pane.yOf(s, s.close[i]!), s.colorAt(i), 1, [1, 2]);
    }
    for (const pl of s.priceLines) {
      const y = pane.yOf(s, pl.price);
      line(y, pl.color, pl.width, pl.dashed ? [5, 4] : []);
      if (pl.title && Number.isFinite(y)) {
        ctx.save();
        ctx.font = this.font;
        const w = ctx.measureText(pl.title).width + 10;
        const x = plotW - w - 6;
        ctx.fillStyle = pl.color;
        ctx.beginPath();
        ctx.roundRect(x, y - LABEL_H / 2, w, LABEL_H, 3);
        ctx.fill();
        ctx.fillStyle = contrastText(pl.color);
        ctx.textBaseline = 'middle';
        ctx.fillText(pl.title, x + 5, y + 0.5);
        ctx.restore();
      }
    }
  }

  private paneTicks(pane: Pane): { price: number; y: number }[] {
    if (this.times.length === 0) return []; // no bars: any number on the axis is made up
    const s = pane.series[0];
    const mode = pane.effectiveMode();
    // Prices finer than the series' tick size are noise on the axis.
    const minStep = mode === 'normal' && s ? 10 ** -precisionOf(s.format) : 0;
    return priceTicks(pane.scale, pane.baseOf(s), 34, minStep);
  }

  private tagsOf(pane: Pane): (AxisLabel & { note?: string })[] {
    const tags: (AxisLabel & { note?: string })[] = [];
    const main = pane === this.mainPane;
    pane.series.forEach((s, k) => {
      for (const pl of s.priceLines) {
        if (!pl.axisLabel) continue;
        const y = pane.yOf(s, pl.price);
        if (Number.isFinite(y))
          tags.push({ coordinate: y, text: this.axisText(pane, s, pl.price), color: pl.color });
      }
      if (!s.options.lastValueVisible) return;
      const i = s.lastIndex();
      if (i < 0) return;
      const y = pane.yOf(s, s.close[i]!);
      if (!Number.isFinite(y)) return;
      const note = main && k === 0 ? (this.lastValueNote?.() ?? undefined) : undefined;
      tags.push({
        coordinate: y,
        text: this.axisText(pane, s, s.close[i]!),
        color: s.colorAt(i),
        note,
      });
    });
    for (const prim of pane.primitives) for (const l of prim.priceLabels?.() ?? []) tags.push(l);
    return tags;
  }

  /** Tag text of a series value on its pane's axis (percent scales show %). */
  private axisText(pane: Pane, s: Series, price: number): string {
    if (pane.effectiveMode() === 'percent')
      return percentFormatter().format(toScaleSpace('percent', price, pane.baseOf(s)));
    if (pane.effectiveMode() === 'indexed')
      return s.format.format(toScaleSpace('indexed', price, pane.baseOf(s)));
    return s.format.format(price);
  }

  /** Axis tick text: in the scale's own units (percent / indexed) when it has them. */
  private tickText(pane: Pane, price: number): string {
    const s = pane.series[0];
    return s ? this.axisText(pane, s, price) : pane.formatter().format(price);
  }

  private measureAxis(
    ctx: CanvasRenderingContext2D,
    pane: Pane,
    ticks: { price: number }[],
  ): number {
    let w = 0;
    ctx.font = this.font;
    for (const t of ticks) w = Math.max(w, ctx.measureText(this.tickText(pane, t.price)).width);
    for (const tag of this.tagsOf(pane)) w = Math.max(w, ctx.measureText(tag.text).width);
    return Math.ceil(w + 20);
  }

  private drawPriceAxis(ctx: CanvasRenderingContext2D, pane: Pane, plotW: number): void {
    const ph = pane.scale.height;
    if (ph <= 0) return;
    const aw = this.width - plotW;
    ctx.save();
    ctx.translate(plotW, pane.top);
    ctx.beginPath();
    ctx.rect(0, 0, aw, ph);
    ctx.clip();
    for (const prim of pane.primitives) {
      if (!prim.drawPriceAxis) continue;
      ctx.save();
      prim.drawPriceAxis(ctx, aw, ph);
      ctx.restore();
    }
    ctx.font = this.font;
    ctx.textBaseline = 'middle';
    const boxes = layoutTags(this.tagsOf(pane), ph).map((tag) => {
      const h = tag.note ? LABEL_H * 2 - 2 : LABEL_H;
      return { tag, h, top: tag.note ? tag.y - LABEL_H / 2 : tag.y - h / 2 };
    });
    ctx.fillStyle = this.colors.text;
    for (const t of this.paneTicks(pane)) {
      if (t.y < 6 || t.y > ph - 6) continue;
      // A tick whose text would peek out from under a tag is dropped (the tag wins).
      if (boxes.some((b) => t.y + 7 > b.top && t.y - 7 < b.top + b.h)) continue;
      ctx.fillRect(0, Math.round(t.y), 4, 1);
      ctx.fillText(this.tickText(pane, t.price), 8, t.y);
    }
    for (const { tag, h, top } of boxes) {
      ctx.fillStyle = tag.color;
      ctx.beginPath();
      ctx.roundRect(1, top, aw - 2, h, 2);
      ctx.fill();
      ctx.fillStyle = tag.textColor ?? contrastText(tag.color);
      ctx.fillText(tag.text, 8, tag.y + 0.5);
      if (tag.note) ctx.fillText(tag.note, 8, tag.y + LABEL_H - 1.5);
    }
    ctx.restore();
  }

  private timeTicks(): { x: number; text: string }[] {
    const n = this.times.length;
    if (n === 0 || this.time.width <= 0) return [];
    const { from, to } = this.visibleIndices();
    const xs: number[] = [];
    const ws: number[] = [];
    const idx: number[] = [];
    // Bars just outside count too: a label must not change because a bigger one left the screen.
    const margin = Math.ceil(TICK_GAP / this.time.spacing);
    const first = Math.max(0, from - margin);
    const last = Math.min(n - 1, to + margin);
    let prev: TimeParts | null = first > 0 ? this.fmt.partsOf(this.times[first - 1]!) : null;
    // Far zoomed out only every k-th bar is a candidate (the label gap is ~90px anyway).
    const stride = Math.max(1, Math.floor(8 / this.time.spacing));
    for (let i = first; i <= last; i++) {
      const p = this.fmt.partsOf(this.times[i]!);
      const w = tickWeight(p, prev);
      prev = p;
      if (stride > 1 && i % stride !== 0 && w < 70) continue;
      xs.push(this.time.toX(i));
      ws.push(w);
      idx.push(i);
    }
    const picked = pickTicks(xs, ws, TICK_GAP);
    return picked
      .filter((k) => idx[k]! >= from && idx[k]! <= to)
      .map((k) => ({ x: xs[k]!, text: this.fmt.tickLabel(this.times[idx[k]!]!, ws[k]!) }));
  }

  private drawTimeAxis(
    ctx: CanvasRenderingContext2D,
    ticks: { x: number; text: string }[],
    plotW: number,
  ): void {
    const top = this.height - TIME_AXIS_H;
    ctx.save();
    ctx.fillStyle = this.colors.background;
    ctx.fillRect(0, top, this.width, TIME_AXIS_H);
    ctx.fillStyle = this.colors.grid;
    ctx.fillRect(0, Math.round(top * this.dpr) / this.dpr, this.width, 1 / this.dpr);
    ctx.beginPath();
    ctx.rect(0, top, plotW, TIME_AXIS_H);
    ctx.clip();
    ctx.translate(0, top);
    for (const p of this.panes) {
      for (const prim of p.primitives) {
        if (!prim.drawTimeAxis) continue;
        ctx.save();
        prim.drawTimeAxis(ctx, plotW, TIME_AXIS_H);
        ctx.restore();
      }
    }
    ctx.font = this.font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillStyle = this.colors.text;
    for (const t of ticks) {
      ctx.fillRect(Math.round(t.x), 0, 1, 4);
      // A label cut by the plot edge reads wrong ("5:00"): leave it out.
      const half = ctx.measureText(t.text).width / 2;
      if (t.x - half < 2 || t.x + half > plotW - 2) continue;
      ctx.fillText(t.text, t.x, TIME_AXIS_H / 2 + 1);
    }
    for (const p of this.panes) {
      for (const prim of p.primitives) {
        for (const l of prim.timeLabels?.() ?? [])
          this.timeTag(ctx, l.coordinate, l.text, l.color, l.textColor);
      }
    }
    ctx.restore();
  }

  private timeTag(
    ctx: CanvasRenderingContext2D,
    x: number,
    text: string,
    color: string,
    textColor?: string,
  ): void {
    const w = ctx.measureText(text).width + 14;
    const left = clamp(x - w / 2, 0, this.plotWidth() - w);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(left, 3, w, TIME_AXIS_H - 6, 2);
    ctx.fill();
    ctx.fillStyle = textColor ?? contrastText(color);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + w / 2, TIME_AXIS_H / 2 + 0.5);
  }

  private drawOverlay(): void {
    const ctx = this.overlay.getContext('2d');
    if (!ctx) return;
    const { dpr, width: W, height: H } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.placeCross();
    this.emitCrosshair();
    const c = this.cross;
    if (!c || this.times.length === 0) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const plotW = this.plotWidth();
    const index = this.crossIndex();
    if (index === null) return;
    const x = this.time.toX(index);
    ctx.save();
    ctx.strokeStyle = this.colors.crosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    const xx = (Math.round(x * dpr) + 0.5) / dpr;
    if (x >= 0 && x <= plotW) {
      ctx.beginPath();
      ctx.moveTo(xx, 0);
      ctx.lineTo(xx, H - TIME_AXIS_H);
      ctx.stroke();
    }
    const pane = c.pane;
    if (pane && Number.isFinite(c.y)) {
      const yy = (Math.round(c.y * dpr) + 0.5) / dpr;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(plotW, yy);
      ctx.stroke();
    }
    ctx.restore();
    ctx.font = this.font;
    // Price tag on the pane's axis.
    if (pane && Number.isFinite(c.y)) {
      const local = c.y - pane.top;
      const price = pane.yToPrice(local);
      if (price !== null) {
        const s = pane.series[0];
        const text = s ? this.axisText(pane, s, price) : pane.formatter().format(price);
        const top = clamp(c.y - LABEL_H / 2, pane.top, pane.top + pane.scale.height - LABEL_H);
        ctx.fillStyle = this.colors.crosshairLabel;
        ctx.beginPath();
        ctx.roundRect(plotW + 1, top, W - plotW - 2, LABEL_H, 2);
        ctx.fill();
        ctx.fillStyle = this.colors.crosshairLabelText;
        ctx.textBaseline = 'middle';
        ctx.fillText(text, plotW + 8, top + LABEL_H / 2 + 0.5);
      }
    }
    // Time tag (future slots extrapolate with the bar step).
    const n = this.times.length;
    const t = index < n ? this.times[index]! : this.times[n - 1]! + (index - (n - 1)) * this.step;
    ctx.save();
    ctx.translate(0, H - TIME_AXIS_H);
    ctx.beginPath();
    ctx.rect(0, 0, plotW, TIME_AXIS_H);
    ctx.clip();
    this.timeTag(
      ctx,
      x,
      this.fmt.full(t, this.step),
      this.colors.crosshairLabel,
      this.colors.crosshairLabelText,
    );
    ctx.restore();
  }

  /** Bar slot under the crosshair (may be a future slot), or null when off the data. */
  private crossIndex(): number | null {
    const c = this.cross;
    if (!c || this.times.length === 0) return null;
    const i = Math.round(this.time.toLogical(c.x));
    return i < 0 ? null : i;
  }

  private emitCrosshair(): void {
    const c = this.cross;
    const i = this.crossIndex();
    const index = i !== null && i < this.times.length ? i : null;
    const key = c ? index : undefined;
    if (key === this.lastCrossIndex) return;
    this.lastCrossIndex = key;
    const user = c?.user ?? true;
    for (const cb of this.crossListeners) cb(index, user);
  }

  // ------------------------------------------------------------------ input

  private bindInput(): void {
    const el = this.element;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };
    on('pointerdown', (e) => this.onDown(e));
    on('pointermove', (e) => this.onMove(e));
    on('pointerup', (e) => this.onUp(e));
    on('pointercancel', (e) => this.onUp(e));
    on('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !this.drag && this.cross?.user) {
        this.cross = null;
        this.invalidateOverlay();
      }
    });
    on('wheel', (e) => this.onWheel(e), { passive: false });
    on('dblclick', (e) => this.onDoubleClick(e));
  }

  /** Where a root-relative point is: a pane plot, a pane's price axis, the time axis or a separator. */
  private regionAt(
    x: number,
    y: number,
  ):
    | { kind: 'plot' | 'price-axis'; pane: Pane }
    | { kind: 'time-axis' }
    | { kind: 'separator'; index: number }
    | null {
    if (y >= this.height - TIME_AXIS_H) return x <= this.plotWidth() ? { kind: 'time-axis' } : null;
    for (let i = 1; i < this.panes.length; i++) {
      const top = this.panes[i]!.top;
      if (Math.abs(y - (top - SEPARATOR / 2)) <= SEPARATOR_HIT)
        return { kind: 'separator', index: i };
    }
    for (const p of this.panes) {
      if (y >= p.top && y < p.top + p.scale.height)
        return { kind: x <= this.plotWidth() ? 'plot' : 'price-axis', pane: p };
    }
    return null;
  }

  private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.element.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onDown(e: PointerEvent): void {
    const p = this.local(e);
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, p);
      if (this.touches.size === 2 && !this.suspended) {
        const [a, b] = [...this.touches.values()];
        this.drag = null;
        this.pinch = {
          dist: Math.hypot(a!.x - b!.x, a!.y - b!.y),
          spacing: this.time.spacing,
          midX: (a!.x + b!.x) / 2,
        };
        return;
      }
    }
    this.stopKinetic();
    if (e.button !== 0 || this.suspended || this.drag) return;
    const region = this.regionAt(p.x, p.y);
    if (!region) return;
    switch (region.kind) {
      case 'plot':
        this.drag = {
          kind: 'pan',
          pointerId: e.pointerId,
          pane: region.pane,
          startX: p.x,
          startY: p.y,
          startOffset: this.time.rightOffset,
          lastX: p.x,
          lastT: performance.now(),
          velocity: 0,
        };
        break;
      case 'price-axis':
        if (!region.pane.scale.range) return;
        this.drag = {
          kind: 'price-axis',
          pointerId: e.pointerId,
          pane: region.pane,
          startY: p.y,
          lastY: p.y,
        };
        break;
      case 'time-axis':
        this.drag = {
          kind: 'time-axis',
          pointerId: e.pointerId,
          startX: p.x,
          startSpacing: this.time.spacing,
          anchor: this.plotWidth(),
        };
        break;
      case 'separator':
        this.drag = {
          kind: 'separator',
          pointerId: e.pointerId,
          index: region.index,
          startY: p.y,
          heights: this.panes.map((q) => q.scale.height),
        };
        break;
    }
    this.element.setPointerCapture?.(e.pointerId);
  }

  private onMove(e: PointerEvent): void {
    const p = this.local(e);
    if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, p);
      if (this.pinch && this.touches.size >= 2) {
        const [a, b] = [...this.touches.values()];
        const dist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (this.pinch.dist > 0) {
          const target = this.pinch.spacing * (dist / this.pinch.dist);
          this.time.zoomAt(this.pinch.midX, target / this.time.spacing);
          this.userMoved = true;
          this.invalidate();
        }
        return;
      }
    }
    const d = this.drag;
    if (d && e.pointerId === d.pointerId) {
      if (this.suspended && d.kind === 'pan') {
        this.drag = null; // a gesture of ours took over
      } else {
        this.dragTo(d, p);
        return;
      }
    }
    if (e.buttons !== 0 && e.pointerType !== 'mouse' && !this.cross) return;
    this.updateCross(p, e.buttons === 0);
  }

  private updateCross(p: { x: number; y: number }, hover: boolean): void {
    const region = this.regionAt(p.x, p.y);
    const inPlot = region?.kind === 'plot';
    this.crossAt = null;
    this.cross = inPlot ? { x: p.x, y: p.y, pane: region.pane, user: true } : null;
    let cursor = '';
    if (region?.kind === 'plot') {
      cursor = 'crosshair';
      if (hover || this.suspended) {
        for (let k = region.pane.primitives.length - 1; k >= 0; k--) {
          const c = region.pane.primitives[k]!.hitTest?.(p.x, p.y - region.pane.top);
          if (c) {
            cursor = c;
            break;
          }
        }
      }
    } else if (region?.kind === 'price-axis') cursor = 'ns-resize';
    else if (region?.kind === 'time-axis') cursor = 'ew-resize';
    else if (region?.kind === 'separator') cursor = 'row-resize';
    if (this.element.style.cursor !== cursor) this.element.style.cursor = cursor;
    this.invalidateOverlay();
  }

  private dragTo(d: Drag, p: { x: number; y: number }): void {
    switch (d.kind) {
      case 'pan': {
        const now = performance.now();
        const dt = Math.max(1, now - d.lastT);
        d.velocity = 0.8 * ((p.x - d.lastX) / dt) + 0.2 * d.velocity;
        d.lastX = p.x;
        d.lastT = now;
        this.time.rightOffset = d.startOffset;
        this.time.scrollPx(p.x - d.startX);
        const scale = d.pane.scale;
        if (!scale.autoScale) {
          scale.pan(p.y - d.startY);
          d.startY = p.y;
        }
        this.userMoved = true;
        this.crossAt = null;
        this.cross = { x: p.x, y: p.y, pane: d.pane, user: true };
        this.element.style.cursor = 'grabbing';
        this.invalidate();
        break;
      }
      case 'price-axis': {
        const dy = p.y - d.lastY;
        d.lastY = p.y;
        d.pane.scale.zoom(Math.exp(dy * 0.006), d.pane.scale.height / 2);
        this.invalidate();
        break;
      }
      case 'time-axis': {
        const target = d.startSpacing * Math.exp((p.x - d.startX) * 0.006);
        this.time.zoomAt(d.anchor, target / this.time.spacing);
        this.userMoved = true;
        this.invalidate();
        break;
      }
      case 'separator': {
        const i = d.index;
        const sum = d.heights[i - 1]! + d.heights[i]!;
        const heights = [...d.heights];
        heights[i - 1] = clamp(d.heights[i - 1]! + (p.y - d.startY), MIN_PANE_H, sum - MIN_PANE_H);
        heights[i] = sum - heights[i - 1]!;
        // Stretch factors stay relative to the price pane (MAIN_STRETCH), as new panes assume.
        const unit = (heights[0]! || 1) / MAIN_STRETCH;
        this.panes.forEach((q, k) => (q.stretch = (heights[k] ?? 0) / unit));
        this.invalidate();
        break;
      }
    }
  }

  private onUp(e: PointerEvent): void {
    if (e.pointerType === 'touch') {
      this.touches.delete(e.pointerId);
      if (this.touches.size < 2) this.pinch = null;
    }
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.drag = null;
    this.element.releasePointerCapture?.(e.pointerId);
    this.element.style.cursor = '';
    if (d.kind === 'pan' && performance.now() - d.lastT < 60 && Math.abs(d.velocity) > 0.25) {
      this.startKinetic(d.velocity);
    }
    this.updateCross(this.local(e), true);
  }

  /** Momentum after a flick: the scroll decays over ~half a second. */
  private startKinetic(v0: number): void {
    let v = clamp(v0, -6, 6); // px per ms
    let last = performance.now();
    const step = () => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      v *= Math.pow(0.994, dt);
      if (Math.abs(v) < 0.02 || this.suspended) {
        this.kinetic = 0;
        return;
      }
      this.time.scrollPx(v * dt);
      this.userMoved = true;
      this.invalidate();
      this.kinetic = requestAnimationFrame(step);
    };
    this.kinetic = requestAnimationFrame(step);
  }

  private stopKinetic(): void {
    if (this.kinetic) cancelAnimationFrame(this.kinetic);
    this.kinetic = 0;
  }

  private onWheel(e: WheelEvent): void {
    if (this.suspended) return;
    const p = this.local(e);
    const region = this.regionAt(p.x, p.y);
    if (!region || region.kind === 'separator') return;
    e.preventDefault();
    this.stopKinetic();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (region.kind === 'price-axis') {
      region.pane.scale.zoom(Math.exp(dy * 0.002), p.y - region.pane.top);
      this.invalidate();
      return;
    }
    if (Math.abs(dx) > Math.abs(dy) || e.shiftKey) {
      // Trackpad sideways swipe / Shift+wheel: scroll in time.
      this.time.scrollPx(-(Math.abs(dx) > Math.abs(dy) ? dx : dy));
    } else {
      // Pinch arrives as ctrl+wheel with small deltas: zoom faster per unit.
      const k = e.ctrlKey ? 0.01 : 0.0025;
      const x = region.kind === 'time-axis' ? this.plotWidth() : p.x;
      this.time.zoomAt(x, Math.exp(-dy * k));
    }
    this.userMoved = true;
    this.invalidate();
  }

  private onDoubleClick(e: MouseEvent): void {
    const p = this.local(e);
    const region = this.regionAt(p.x, p.y);
    if (region?.kind === 'price-axis') this.setAutoScale(region.pane, true);
    else if (region?.kind === 'time-axis') {
      this.resetTimeScale();
      this.userMoved = true;
    }
  }
}

/**
 * Spread tags vertically so none overlap, keeping each as close to its value as possible.
 * `pinned` tags (drawing price levels) stay on their coordinate so a crowded / collapsed
 * scale never drifts the label off the drawing line; other tags pack around them.
 */
export function layoutTags<T extends { coordinate: number; note?: string; pinned?: boolean }>(
  tags: readonly T[],
  height: number,
): (T & { y: number })[] {
  const items = tags
    .map((t) => ({ ...t, y: t.coordinate, h: t.note ? LABEL_H * 2 - 2 : LABEL_H }))
    .filter((t) => t.y > -LABEL_H && t.y < height + LABEL_H)
    .sort((a, b) => a.y - b.y);
  for (const t of items) {
    if (!t.pinned) continue;
    // Clamp into the pane; never nudge away from the level for packing.
    const half = LABEL_H / 2;
    t.y = Math.min(Math.max(t.coordinate, half), height - t.h + half);
  }
  // Push unpinned tags down past prior tags (pinned act as fixed obstacles).
  for (let i = 1; i < items.length; i++) {
    const cur = items[i]!;
    if (cur.pinned) continue;
    let y = cur.y;
    for (let j = 0; j < i; j++) {
      const prev = items[j]!;
      const prevBottom = prev.y - LABEL_H / 2 + prev.h;
      const curTop = y - LABEL_H / 2;
      if (curTop < prevBottom + 1) y = prevBottom + 1 + LABEL_H / 2;
    }
    cur.y = y;
  }
  // Pull unpinned tags back up from the bottom / next obstacle.
  for (let i = items.length - 1; i >= 0; i--) {
    const cur = items[i]!;
    if (cur.pinned) continue;
    let limit = height;
    for (let j = i + 1; j < items.length; j++) {
      const next = items[j]!;
      limit = Math.min(limit, next.y - LABEL_H / 2 - 1);
    }
    const bottom = cur.y - LABEL_H / 2 + cur.h;
    if (bottom > limit) cur.y -= bottom - limit;
  }
  return items;
}

function medianStep(times: readonly number[]): number {
  if (times.length < 2) return 60;
  const diffs: number[] = [];
  for (let i = Math.max(1, times.length - 200); i < times.length; i++)
    diffs.push(times[i]! - times[i - 1]!);
  diffs.sort((a, b) => a - b);
  return diffs[diffs.length >> 1] || 60;
}

/** Decimals a formatter prints (from a sample), for the minimum tick step. */
function precisionOf(f: PriceFormatter): number {
  const s = f.format(1.5);
  const m = s.match(/\.(\d+)/);
  return m ? m[1]!.length : 0;
}

/** White or near-black text, whichever reads better on `color`. */
export function contrastText(color: string): string {
  const rgb = parseRgb(color);
  if (!rgb) return '#ffffff';
  const [r, g, b] = rgb;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? '#131722' : '#ffffff';
}

function parseRgb(color: string): [number, number, number] | null {
  const m = color.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const [r = 0, g = 0, b = 0] = m[1]!
      .split(/[,\s/]+/)
      .filter(Boolean)
      .map(Number);
    return [r, g, b];
  }
  const h = color.match(/^#([0-9a-f]{6})/i);
  if (!h) return null;
  const n = parseInt(h[1]!, 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
