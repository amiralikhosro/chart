import type { Bar } from '@repo/types';
import type {
  ChartCore,
  ChartOptions,
  ChartTheme,
  MarkerSpec,
  PriceLineDrag,
  PriceLineSpec,
  ScaleOptions,
  SeriesKind,
  SeriesStyle,
  StudySpec,
  TimeRange,
  Unsubscribe,
} from './types';
import { planStudyUpdate, type StudySnapshot } from './study-plan';
import { ChartEngine, type Pane } from './engine/chart';
import { priceFormatter, volumeFormatter, type PriceFormatter } from './engine/format';
import type { Series } from './engine/series';
import {
  DEFAULT_SERIES_OPTIONS,
  withAlpha,
  type SeriesOptions,
  type SeriesType,
} from './engine/series';
import type { Primitive } from './engine/types';
import { DrawingLayer } from './drawings/layer';
import { TimeMap } from './drawings/time-map';
import { ProfileLayer, type ProfileData } from './profile-layer';
import { ScriptDrawingsLayer } from './script-drawings-layer';
import { Countdown } from './countdown-layer';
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

interface StudyState {
  spec: StudySpec;
  pane: Pane;
  series: Map<string, Series>;
  /** Script lines/labels/boxes on the study's pane. */
  drawLayer: ScriptDrawingsLayer;
  /** What the series currently show; null before the first send. */
  rendered: StudySnapshot | null;
}

interface CompareState {
  series: Series;
  bars: Bar[];
}

/** Bars shown when a chart (re)loads, and empty slots kept right of the last one. */
const INITIAL_BARS = 180;
const RIGHT_PAD_BARS = 5;
/**
 * Bars that decide the newest Heikin Ashi bar: each open is the mean of the previous open and
 * close, so what came before halves with every bar and is below double precision by then.
 */
const HA_MEMORY = 64;

/** Stretch of a separate study pane; the price pane's is 2 (so one study pane is ~13%). */
const STUDY_PANE_STRETCH = 0.3;

/** Grab distance (px) of a draggable price line. */
const LINE_GRAB = 6;

/** Kinds drawn from closes only. */
const VALUE_KINDS: ReadonlySet<SeriesKind> = new Set([
  'line',
  'area',
  'line-markers',
  'step-line',
  'baseline',
  'columns',
]);

/** ChartCore on our own canvas engine (`engine/`). */
export class CanvasChart implements ChartCore {
  private readonly engine: ChartEngine;
  private series: Series;
  private kind: SeriesKind = 'candles';
  private bars: Bar[] = [];
  private indexByTime = new Map<number, number>();
  private timeMap = new TimeMap([]);
  private theme: ChartTheme;
  private seriesStyle: SeriesStyle = {};
  private precision = 2;
  private format: PriceFormatter = priceFormatter(2);
  private readonly studies = new Map<string, StudyState>();
  /** Bumped whenever history is replaced or prepended (see planStudyUpdate). */
  private generation = 0;
  private destroyed = false;
  private readonly drawings: DrawingLayer;
  private readonly profile: ProfileLayer;
  private readonly lineGrip: Primitive;
  private readonly compares = new Map<string, CompareState>();
  private priceLineSpecs: readonly PriceLineSpec[] = [];
  private markerSpecs: readonly MarkerSpec[] = [];
  private readonly lineDragListeners = new Set<(e: PriceLineDrag) => void>();
  private readonly unbindLineDrag: () => void;
  private readonly heikinAshi: ChartOptions['heikinAshi'];
  private readonly countdown: Countdown;
  private scale: ScaleOptions = { mode: 'normal', invert: false };
  private tool: ToolId | null = null;

  constructor(container: HTMLElement, options: ChartOptions) {
    this.theme = options.theme;
    this.heikinAshi = options.heikinAshi;
    let zone = options.timeZone ?? 'local';
    try {
      Intl.DateTimeFormat(undefined, { timeZone: zone === 'local' ? undefined : zone });
    } catch {
      zone = 'local';
    }
    this.engine = new ChartEngine(container, this.engineColors(), zone);
    this.countdown = new Countdown(() => this.engine.requestRedraw());
    this.engine.lastValueNote = () => this.countdown.text();
    this.series = this.createSeries();
    // Price-line drags take the press before the drawing layer and the chart see it.
    this.unbindLineDrag = this.bindLineDrag();
    this.drawings = new DrawingLayer(this.layerColors());
    // The magnet snaps to what is drawn: Heikin Ashi values only when that's the chart type.
    this.drawings.setDisplayedBars(() =>
      this.kind === 'heikin-ashi' ? this.transformed() : this.bars,
    );
    this.profile = new ProfileLayer(this.profileColors());
    const main = this.engine.mainPane;
    this.engine.attach(main, this.profile);
    this.engine.attach(main, this.drawings);
    // Last: its hover cursor wins over the drawings under a draggable line.
    this.lineGrip = {
      hitTest: (_x, y) => (this.lineAtY(y) >= 0 ? 'ns-resize' : null),
    };
    this.engine.attach(main, this.lineGrip);
  }

  // ------------------------------------------------------------------ price lines

  onPriceLineDrag(callback: (e: PriceLineDrag) => void): Unsubscribe {
    this.lineDragListeners.add(callback);
    return () => this.lineDragListeners.delete(callback);
  }

  /** Index of the draggable price line within grab distance of a pane y. */
  private lineAtY(y: number): number {
    if (this.tool) return -1; // a drawing tool places points, even on a line
    const pane = this.engine.mainPane;
    let best = -1;
    let bestDist = LINE_GRAB;
    this.priceLineSpecs.forEach((spec, i) => {
      if (!spec.draggable) return;
      const line = this.series.priceLines[i];
      const yy = line ? pane.priceToY(line.price) : null;
      if (yy === null) return;
      const d = Math.abs(yy - y);
      if (d <= bestDist) {
        best = i;
        bestDist = d;
      }
    });
    return best;
  }

  /**
   * Own pointer handling (capture phase, ahead of the drawing layer and the chart): grabbing
   * a draggable line suspends chart navigation until release.
   */
  private bindLineDrag(): () => void {
    const root = this.engine.element;
    let drag: { i: number; pointer: number; release: () => void } | null = null;
    const emit = (e: PriceLineDrag) => this.lineDragListeners.forEach((l) => l(e));
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || this.destroyed) return;
      const at = this.engine.paneAtClient(e.clientX, e.clientY);
      if (!at || at.pane !== this.engine.mainPane) return;
      const i = this.lineAtY(at.y);
      if (i < 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      drag = { i, pointer: e.pointerId, release: this.engine.suspendInteraction() };
      root.setPointerCapture?.(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      e.stopImmediatePropagation();
      const pane = this.engine.mainPane;
      const price = pane.yToPrice(e.clientY - pane.clientRect().top);
      const spec = this.priceLineSpecs[drag.i];
      const line = this.series.priceLines[drag.i];
      if (price === null || !spec || !line) return;
      line.price = price;
      this.engine.requestRedraw();
      emit({ id: spec.id, price, phase: 'move' });
    };
    const up = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      e.stopImmediatePropagation();
      const spec = this.priceLineSpecs[drag.i];
      const line = this.series.priceLines[drag.i];
      drag.release();
      drag = null;
      root.releasePointerCapture?.(e.pointerId);
      if (spec && line) emit({ id: spec.id, price: line.price, phase: 'end' });
    };
    root.addEventListener('pointerdown', down, true);
    root.addEventListener('pointermove', move, true);
    root.addEventListener('pointerup', up, true);
    root.addEventListener('pointercancel', up, true);
    return () => {
      root.removeEventListener('pointerdown', down, true);
      root.removeEventListener('pointermove', move, true);
      root.removeEventListener('pointerup', up, true);
      root.removeEventListener('pointercancel', up, true);
    };
  }

  setPriceLines(lines: readonly PriceLineSpec[]): void {
    if (this.destroyed) return;
    this.priceLineSpecs = lines;
    this.series.priceLines = lines.map((l) => ({
      price: l.price,
      color: l.color,
      title: l.title,
      width: l.lineWidth ?? 1,
      dashed: !!l.dashed,
      axisLabel: true,
    }));
    this.engine.requestRedraw();
  }

  setMarkers(markers: readonly MarkerSpec[]): void {
    if (this.destroyed) return;
    this.markerSpecs = markers;
    this.applyMarkers();
  }

  private applyMarkers(): void {
    this.series.markers = [...this.markerSpecs]
      .sort((a, b) => a.time - b.time)
      .flatMap((m) => {
        const index = this.indexAtOrBefore(m.time);
        return index === null
          ? []
          : [{ index, position: m.position, shape: m.shape, color: m.color, text: m.text }];
      });
    this.engine.requestRedraw();
  }

  // ------------------------------------------------------------------ view & settings

  setTimeZone(zone: string): void {
    try {
      this.engine.setTimeZone(zone);
    } catch {
      // unknown zone: keep the current one
    }
  }

  setDrawingIntervalKind(kind: IntervalKind | null): void {
    this.drawings.setIntervalKind(kind);
  }

  resetView(): void {
    this.engine.setAutoScale(this.engine.mainPane, true);
    this.fitContent();
  }

  resetScales(): void {
    this.engine.resetScales();
  }

  setBarCountdown(closeOf: ((barTime: number) => number) | null): void {
    this.countdown.setCloseTime(closeOf);
    this.countdown.setLastTime(this.bars.at(-1)?.time ?? null);
  }

  setGrid(grid: { vert: boolean; horz: boolean }): void {
    this.engine.setGrid(grid);
  }

  visiblePriceRange(): { from: number; to: number } | null {
    const pane = this.engine.mainPane;
    const h = pane.height();
    const top = pane.yToPrice(0);
    const bottom = pane.yToPrice(h);
    if (top === null || bottom === null || h <= 0) return null;
    return { from: Math.min(top, bottom), to: Math.max(top, bottom) };
  }

  setScale(scale: ScaleOptions): void {
    this.scale = scale;
    this.updateScaleMode();
  }

  /** The user's scale; percent while comparing (all series start at 0% at the left edge). */
  private updateScaleMode(): void {
    const s = this.engine.mainPane.scale;
    const modes = ['normal', 'log', 'percent', 'indexed'] as const;
    // Stale saved modes fall back to linear.
    s.mode =
      this.compares.size > 0 ? 'percent' : (modes.find((m) => m === this.scale.mode) ?? 'normal');
    s.invert = this.scale.invert;
    s.autoScale = true;
    this.engine.requestRedraw();
  }

  setTheme(theme: ChartTheme): void {
    this.theme = theme;
    this.engine.setColors(this.engineColors());
    this.applySeriesOptions();
    this.drawings.setColors(this.layerColors());
    this.profile.setColors(this.profileColors());
  }

  setSeriesStyle(style: SeriesStyle): void {
    this.seriesStyle = { ...style };
    this.applySeriesOptions();
  }

  setPricePrecision(precision: number): void {
    this.precision = precision;
    this.format = priceFormatter(precision);
    this.series.format = this.format;
    this.engine.requestRedraw();
  }

  setVolumeProfile(profile: ProfileData | null): void {
    if (!this.destroyed) this.profile.set(profile);
  }

  setProfileProvider(
    provider:
      ((from: number, to: number, rows: number, valueArea: number) => ProfileData | null) | null,
  ): void {
    this.drawings.setProfileProvider(provider);
  }

  async snapshot(): Promise<Blob | null> {
    return this.engine.snapshot();
  }

  /**
   * Initial view: the latest bars at a readable width. Fitting a whole long history packs
   * 1000 candles (or renko bricks) into ~1px each; older bars are a scroll away.
   */
  fitContent(): void {
    const n = this.bars.length;
    if (n === 0) return;
    this.engine.setVisibleLogical(Math.max(0, n - INITIAL_BARS), n - 1 + RIGHT_PAD_BARS);
  }

  // ------------------------------------------------------------------ series kind & data

  setSeriesKind(kind: SeriesKind): void {
    if (kind === this.kind) return;
    if (kind === 'heikin-ashi' && !this.heikinAshi)
      throw new Error('heikinAshi transform not provided');
    const old = this.series;
    this.kind = kind;
    this.series = this.createSeries();
    // Price lines and markers belong to the price series: carry them over.
    this.series.priceLines = old.priceLines;
    this.engine.removeSeries(old);
    this.engine.moveSeriesFirst(this.engine.mainPane, this.series); // under overlay studies
    this.loadMainData();
    this.applyMarkers();
  }

  setBars(bars: readonly Bar[]): void {
    this.generation++;
    this.bars = [...bars];
    this.reindex();
    // Studies of the previous history (another interval/symbol) must not show against the
    // new bars: they redraw once they are recomputed.
    for (const state of this.studies.values()) {
      for (const s of state.series.values()) s.setValues([]);
      state.rendered = null;
    }
    this.loadMainData();
    for (const c of this.compares.values()) this.alignCompare(c);
    this.applyMarkers();
    this.drawings.setBars(this.bars);
    this.countdown.setLastTime(this.bars.at(-1)?.time ?? null);
  }

  prependBars(bars: readonly Bar[]): void {
    const first = this.bars[0]?.time ?? Infinity;
    const older = bars.filter((b) => b.time < first);
    if (older.length === 0) return;
    // The view is anchored to the last bar, so the same bars stay on screen.
    this.generation++;
    this.bars = [...older, ...this.bars];
    this.reindex();
    this.shiftStudies(older.length);
    this.loadMainData();
    for (const c of this.compares.values()) this.alignCompare(c);
    this.applyMarkers();
    this.drawings.setBars(this.bars);
  }

  /** Until they are recomputed for the new history, studies stay on the bars they belong to. */
  private shiftStudies(by: number): void {
    for (const state of this.studies.values())
      for (const s of state.series.values()) s.shiftValues(by);
  }

  dropOldestBars(count: number): void {
    const n = Math.min(Math.max(0, count), Math.max(0, this.bars.length - 1));
    if (n === 0) return;
    this.generation++;
    this.bars.splice(0, n);
    this.reindex();
    this.shiftStudies(-n);
    this.loadMainData();
    for (const c of this.compares.values()) this.alignCompare(c);
    this.applyMarkers();
    this.drawings.setBars(this.bars);
  }

  updateBar(bar: Bar): void {
    const last = this.bars.at(-1);
    if (last && bar.time < last.time) return; // stale
    const n = this.bars.length;
    if (last && bar.time === last.time) {
      this.bars[n - 1] = bar;
      this.drawings.barsChanged();
    } else {
      this.bars.push(bar);
      this.indexByTime.set(bar.time, this.bars.length - 1);
      this.timeMap = new TimeMap(this.bars.map((b) => b.time));
      this.engine.setLastTime(bar.time);
      this.drawings.setBars(this.bars); // a new slot: the time map changed
    }
    const i = this.bars.length - 1;
    const shown =
      this.kind === 'heikin-ashi' && this.heikinAshi
        ? this.heikinAshi(this.bars.slice(-HA_MEMORY)).at(-1)!
        : bar;
    this.writePoint(i, shown);
    for (const c of this.compares.values()) this.alignCompareTail(c);
    this.countdown.setLastTime(bar.time);
    this.engine.requestRedraw();
  }

  /** Main series data from the bars (Heikin Ashi transformed when that's the kind). */
  private loadMainData(): void {
    this.engine.setTimes(this.bars.map((b) => b.time));
    const src = this.kind === 'heikin-ashi' ? this.transformed() : this.bars;
    const s = this.series;
    if (this.kind === 'columns') {
      const { up, down } = this.styled();
      s.setValues(
        src.map((b) => b.close),
        src.map((b) => (b.close >= b.open ? up : down)),
      );
    } else if (VALUE_KINDS.has(this.kind)) s.setValues(src.map((b) => b.close));
    else s.setOhlc(src);
    // Baseline: the level is the first loaded bar's close.
    if (this.kind === 'baseline') s.options.baseValue = this.bars[0]?.close ?? 0;
    this.engine.requestRedraw();
  }

  private writePoint(i: number, b: Bar): void {
    const s = this.series;
    if (this.kind === 'columns') {
      const { up, down } = this.styled();
      s.setValueAt(i, b.close, b.close >= b.open ? up : down);
    } else if (VALUE_KINDS.has(this.kind)) s.setValueAt(i, b.close);
    else s.setBarAt(i, b);
  }

  private reindex(): void {
    this.indexByTime = new Map(this.bars.map((b, i) => [b.time, i]));
    this.timeMap = new TimeMap(this.bars.map((b) => b.time));
  }

  private transformed(): Bar[] {
    return this.heikinAshi ? this.heikinAshi(this.bars) : this.bars;
  }

  /** Index of the bar containing `time` (the last bar at or before it). */
  private indexAtOrBefore(time: number): number | null {
    const exact = this.indexByTime.get(time);
    if (exact !== undefined) return exact;
    const b = this.bars;
    if (b.length === 0 || time < b[0]!.time) return null;
    let lo = 0;
    let hi = b.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (b[mid]!.time <= time) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // ------------------------------------------------------------------ compare symbols

  setCompare(id: string, bars: readonly Bar[], color: string): void {
    if (this.destroyed) return;
    let entry = this.compares.get(id);
    if (!entry) {
      const series = this.engine.addSeries(this.engine.mainPane, 'line', {
        color,
        lineWidth: 2,
        lastValueVisible: true,
      });
      entry = { series, bars: [] };
      this.compares.set(id, entry);
      this.updateScaleMode();
    }
    entry.series.options.color = color;
    entry.series.format = this.format;
    entry.bars = [...bars];
    this.alignCompare(entry);
  }

  prependCompare(id: string, bars: readonly Bar[]): void {
    const entry = this.compares.get(id);
    if (!entry) return;
    const first = entry.bars[0]?.time ?? Infinity;
    const older = bars.filter((b) => b.time < first);
    if (older.length === 0) return;
    entry.bars = [...older, ...entry.bars];
    this.alignCompare(entry);
  }

  updateCompare(id: string, bar: Bar): void {
    const entry = this.compares.get(id);
    const last = entry?.bars.at(-1);
    if (!entry || (last && bar.time < last.time)) return;
    if (last && bar.time === last.time) entry.bars[entry.bars.length - 1] = bar;
    else entry.bars.push(bar);
    this.alignCompareTail(entry);
    this.engine.requestRedraw();
  }

  removeCompare(id: string): void {
    const entry = this.compares.get(id);
    if (!entry || this.destroyed) return;
    this.engine.removeSeries(entry.series);
    this.compares.delete(id);
    this.updateScaleMode();
  }

  /**
   * A compare symbol's closes on this chart's bars: each bar takes the compare bar open at
   * its time (as-of join), so other sessions/intervals never punch holes in the time axis.
   */
  private alignCompare(c: CompareState): void {
    const out = new Array<number>(this.bars.length).fill(NaN);
    let k = -1;
    for (let i = 0; i < this.bars.length; i++) {
      const t = this.bars[i]!.time;
      while (k + 1 < c.bars.length && c.bars[k + 1]!.time <= t) k++;
      if (k >= 0) out[i] = c.bars[k]!.close;
    }
    c.series.setValues(out);
    this.engine.requestRedraw();
  }

  /** Live update: only the newest bars can see a changed compare bar. */
  private alignCompareTail(c: CompareState): void {
    const last = c.bars.at(-1);
    if (!last) return;
    for (let i = this.bars.length - 1; i >= 0 && this.bars[i]!.time >= last.time; i--)
      c.series.setValueAt(i, last.close);
    // A main bar appended with no newer compare bar carries the last compare close.
    for (let i = c.series.length; i < this.bars.length; i++) c.series.setValueAt(i, last.close);
  }

  // ------------------------------------------------------------------ drawings

  setDrawingTool(tool: ToolId | null): void {
    this.tool = tool;
    this.drawings.setTool(tool);
  }

  setDrawings(drawings: readonly Drawing[]): void {
    this.drawings.setDrawings(drawings);
  }

  updateDrawing(id: string, patch: DrawingPatch): void {
    this.drawings.update(id, patch);
  }

  deleteDrawing(id: string): void {
    this.drawings.remove(id);
  }

  cancelDrawing(): void {
    this.drawings.cancel();
  }

  finishDrawing(): void {
    this.drawings.finishOpen();
  }

  selectedDrawing(): string | null {
    return this.drawings.selectedId();
  }

  selectedDrawings(): string[] {
    return this.drawings.selectedIds();
  }

  setSelectedDrawings(ids: readonly string[]): void {
    this.drawings.selectIds(ids);
  }

  selectAllDrawings(): void {
    this.drawings.selectAll();
  }

  deleteSelectedDrawings(): void {
    this.drawings.removeSelected();
  }

  selectDrawing(id: string | null): void {
    this.drawings.selectDrawing(id);
  }

  setDrawingStyle(style: DrawingStyle): void {
    this.drawings.setDefaultStyle(style);
  }

  setToolDefaults(defaults: ToolDefaults): void {
    this.drawings.setToolDefaults(defaults);
  }

  setMagnet(mode: MagnetMode | boolean): void {
    this.drawings.setMagnet(mode);
  }

  onDrawingEvent(callback: (e: DrawingEvent) => void): Unsubscribe {
    return this.drawings.onEvent(callback);
  }

  // ------------------------------------------------------------------ events & sync

  onNearStart(callback: () => void, threshold = 50): Unsubscribe {
    return this.engine.onRangeChange(() => {
      const r = this.engine.visibleLogical();
      if (r && this.bars.length > 0 && r.from < threshold) callback();
    });
  }

  onCrosshairBar(callback: (bar: Bar | null) => void): Unsubscribe {
    return this.engine.onCrosshair((index) =>
      callback(index === null ? null : (this.bars[index] ?? null)),
    );
  }

  onCrosshairTime(callback: (time: number | null) => void): Unsubscribe {
    return this.engine.onCrosshair((index, user) => {
      if (!user) return; // set by setCrosshairTime, not the user
      callback(index === null ? null : (this.bars[index]?.time ?? null));
    });
  }

  setCrosshairTime(time: number | null): void {
    if (this.destroyed) return;
    const i = time === null ? null : this.indexAtOrBefore(time);
    // Another chart's interval may differ: snap to the bar that contains `time`.
    if (i === null) this.engine.setCrosshairIndex(null);
    else this.engine.setCrosshairIndex(i, this.bars[i]!.close);
  }

  onVisibleTimeRangeChange(callback: (range: TimeRange) => void): Unsubscribe {
    return this.engine.onRangeChange((user) => {
      if (!user) return;
      const r = this.engine.visibleLogical();
      if (!r) return;
      // Exact (fractional) times, so a synced chart lines up to the pixel, future space too.
      const from = this.timeMap.logicalToTimeExact(r.from);
      const to = this.timeMap.logicalToTimeExact(r.to);
      if (from !== null && to !== null) callback({ from, to });
    });
  }

  setVisibleTimeRange(range: TimeRange): void {
    if (this.destroyed || this.bars.length === 0) return;
    const from = this.timeMap.timeToLogical(range.from);
    const to = this.timeMap.timeToLogical(range.to);
    if (from === null || to === null || !(to > from)) return;
    // The engine maps the visible edges; setVisibleLogical counts bar centres.
    this.engine.setVisibleLogical(from + 0.5, to - 0.5);
  }

  visibleBarRange(): { from: number; to: number } | null {
    const r = this.engine.visibleLogical();
    const n = this.bars.length;
    if (!r || n === 0) return null;
    const from = Math.max(0, Math.floor(r.from));
    const to = Math.min(n - 1, Math.ceil(r.to));
    return from > to ? null : { from, to };
  }

  onVisibleBarsChange(callback: () => void): Unsubscribe {
    return this.engine.onRangeChange(() => callback());
  }

  timeAtClient(clientX: number, clientY: number): number | null {
    const at = this.engine.paneAtClient(clientX, clientY);
    if (!at || at.pane !== this.engine.mainPane || this.bars.length === 0) return null;
    const i = Math.min(this.bars.length - 1, Math.max(0, Math.round(this.engine.xToLogical(at.x))));
    return this.bars[i]!.time;
  }

  // ------------------------------------------------------------------ studies

  setStudy(spec: StudySpec): void {
    if (this.destroyed) return;
    if (spec.lines.some((l) => l.values.length !== this.bars.length)) return; // stale: bars moved on
    let state = this.studies.get(spec.id);
    if (!state || !sameShape(state.spec, spec)) {
      if (state) this.removeStudy(spec.id);
      state = this.createStudy(spec);
    }
    state.drawLayer.set(spec.drawings, '#ffffff');
    const prevSpec = state.spec;
    const colorsChanged =
      prevSpec !== spec &&
      spec.lines.some((l) => prevSpec.lines.find((p) => p.id === l.id)?.color !== l.color);
    const next: StudySnapshot = {
      generation: this.generation,
      length: this.bars.length,
      firstTime: this.bars[0]?.time,
      revision: spec.revision,
    };
    const plan = planStudyUpdate(state.rendered, next, colorsChanged);
    const format = studyFormat(spec);
    state.pane.fallbackFormat = format;
    const levels = spec.levels ?? [];

    spec.lines.forEach((line, k) => {
      const s = state.series.get(line.id);
      if (!s) return;
      s.format = format;
      s.options.color = line.color;
      if (line.kind === 'line') s.options.lineWidth = line.lineWidth ?? 1;
      // Guide levels (e.g. RSI 30/70) on the first plot, without axis tags.
      if (k === 0)
        s.priceLines = levels.map((l) => ({
          price: l.price,
          color: l.color,
          width: 1,
          dashed: true,
          title: '',
          axisLabel: false,
        }));
      const last = this.bars.length - 1;
      if (plan === 'tail') s.setValueAt(last, line.values[last]!, line.colors?.[last]);
      else if (plan === 'append') {
        // The previous last point gets its final value, then the new bar is appended.
        s.setValueAt(last - 1, line.values[last - 1]!, line.colors?.[last - 1]);
        s.setValueAt(last, line.values[last]!, line.colors?.[last]);
      } else s.setValues(line.values, line.colors);
    });
    state.spec = spec;
    state.rendered = next;
    this.engine.requestRedraw();
  }

  removeStudy(id: string): void {
    const state = this.studies.get(id);
    if (!state || this.destroyed) return;
    for (const s of state.series.values()) this.engine.removeSeries(s);
    this.engine.detach(state.pane, state.drawLayer);
    if (state.pane !== this.engine.mainPane) this.engine.removePane(state.pane);
    this.studies.delete(id);
  }

  private createStudy(spec: StudySpec): StudyState {
    const pane =
      spec.pane === 'separate' ? this.engine.addPane(STUDY_PANE_STRETCH) : this.engine.mainPane;
    const series = new Map<string, Series>();
    for (const line of spec.lines) {
      const s = this.engine.addSeries(pane, line.kind, {
        color: line.color,
        areaTop: withAlpha(line.color, 0.3),
        areaBottom: withAlpha(line.color, 0.03),
        lineWidth: line.lineWidth ?? 1,
        lastValueVisible: true,
      });
      series.set(line.id, s);
    }
    const drawLayer = new ScriptDrawingsLayer((t) => this.drawings.timeToX(t), '#ffffff');
    this.engine.attach(pane, drawLayer);
    const state: StudyState = { spec, pane, series, drawLayer, rendered: null };
    this.studies.set(spec.id, state);
    return state;
  }

  destroy(): void {
    this.destroyed = true;
    this.countdown.stop();
    this.unbindLineDrag();
    this.lineDragListeners.clear();
    this.engine.destroy();
  }

  // ------------------------------------------------------------------ colors

  private engineColors() {
    const t = this.theme;
    return {
      background: t.background,
      text: t.text,
      grid: t.grid,
      crosshair: withAlpha(t.text, 0.75),
      crosshairLabel: t.labelText,
      crosshairLabelText: t.background,
    };
  }

  private layerColors() {
    const t = this.theme;
    return {
      up: t.up,
      down: t.down,
      text: t.labelText,
      labelBg: t.labelBg,
      anchorFill: t.anchorFill,
    };
  }

  private profileColors() {
    const t = this.theme;
    return { inside: t.profileInside, outside: t.profileOutside, poc: t.profilePoc };
  }

  /** Theme colors with the user's up/down/line colors swapped in. */
  private styled() {
    const st = this.seriesStyle;
    return {
      ...this.theme,
      ...(st.upColor ? { up: st.upColor } : {}),
      ...(st.downColor ? { down: st.downColor } : {}),
      ...(st.lineColor ? { line: st.lineColor } : {}),
    };
  }

  private seriesType(): SeriesType {
    switch (this.kind) {
      case 'bars':
        return 'bars';
      case 'line':
      case 'line-markers':
      case 'step-line':
        return 'line';
      case 'area':
        return 'area';
      case 'baseline':
        return 'baseline';
      case 'columns':
        return 'histogram';
      default:
        return 'candles';
    }
  }

  private seriesOptions(): Partial<SeriesOptions> {
    const t = this.styled();
    const st = this.seriesStyle;
    const lineWidth = st.lineWidth ?? 2;
    const common = { lastValueVisible: true, lastPriceLine: true };
    switch (this.kind) {
      case 'line':
        return { ...common, color: t.line, lineWidth };
      case 'line-markers':
        return { ...common, color: t.line, lineWidth, pointMarkers: true };
      case 'step-line':
        return { ...common, color: t.line, lineWidth, step: true };
      case 'area':
        return {
          ...common,
          color: t.line,
          lineWidth,
          areaTop: t.areaTop,
          areaBottom: t.areaBottom,
        };
      case 'baseline':
        return {
          ...common,
          upColor: t.up,
          downColor: t.down,
          color: t.text,
          lineWidth,
          baseValue: this.bars[0]?.close ?? 0,
        };
      case 'columns':
        return { ...common, color: t.line };
      case 'bars':
        return { ...common, upColor: t.up, downColor: t.down };
      // Bricks: bodies only, outlined in the background so adjacent bricks stay distinct.
      case 'renko':
      case 'line-break':
      case 'kagi':
      case 'pnf':
        return {
          ...common,
          upColor: t.up,
          downColor: t.down,
          borderVisible: true,
          borderUpColor: t.background,
          borderDownColor: t.background,
          wickVisible: false,
        };
      default: {
        // Candles, Heikin Ashi, range bars, hollow candles.
        const o: Partial<SeriesOptions> = {
          ...common,
          upColor: t.up,
          downColor: t.down,
          borderVisible: false,
          hollowUp: this.kind === 'hollow-candles',
        };
        if (this.kind === 'hollow-candles') o.borderVisible = true;
        if (st.bodyVisible === false) {
          // Without bodies the outline carries the candle.
          o.bodyVisible = false;
          o.borderVisible = true;
        } else if (st.borderVisible !== undefined) o.borderVisible = st.borderVisible;
        if (st.wickVisible !== undefined) o.wickVisible = st.wickVisible;
        return o;
      }
    }
  }

  private createSeries(): Series {
    const s = this.engine.addSeries(this.engine.mainPane, this.seriesType(), this.seriesOptions());
    s.format = this.format;
    return s;
  }

  private applySeriesOptions(): void {
    this.series.options = { ...DEFAULT_SERIES_OPTIONS, ...this.seriesOptions() };
    // Column colors are baked per bar.
    if (this.kind === 'columns') this.loadMainData();
    this.engine.requestRedraw();
  }
}

function studyFormat(spec: StudySpec): PriceFormatter {
  return spec.format === 'volume' ? volumeFormatter() : priceFormatter(spec.precision ?? 2);
}

/**
 * Whether existing series can be reused. Colors and precision are NOT part of the shape:
 * they are re-applied in place, so a theme switch never tears down (and reorders) panes.
 */
function sameShape(a: StudySpec, b: StudySpec): boolean {
  const levels = (s: StudySpec) => (s.levels ?? []).map((l) => l.price).join(',');
  return (
    a.pane === b.pane &&
    a.lines.length === b.lines.length &&
    a.lines.every((l, i) => l.id === b.lines[i]?.id && l.kind === b.lines[i]?.kind) &&
    levels(a) === levels(b)
  );
}
