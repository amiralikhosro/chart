import {
  AreaSeries,
  BarSeries,
  BaselineSeries,
  LineType,
  CandlestickSeries,
  ColorType,
  TickMarkType,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
  createSeriesMarkers,
  type ISeriesMarkersPluginApi,
  type IChartApi,
  type IPaneApi,
  type IPriceLine,
  type ISeriesApi,
  type LogicalRange,
  type MouseEventParams,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Bar } from '@repo/types';
import type {
  ChartCore,
  ChartOptions,
  ChartTheme,
  SeriesStyle,
  MarkerSpec,
  PriceLineDrag,
  ScaleOptions,
  PriceLineSpec,
  SeriesKind,
  StudySpec,
  TimeRange,
  Unsubscribe,
} from './types';
import { planStudyUpdate, type StudySnapshot } from './study-plan';
import { paneContentElement } from '@tradingview/lwc-toolkit/dom/pane-element';
import { DrawingLayer } from './drawings/lwc-layer';
import { ProfileLayer, type ProfileData } from './profile-layer';
import { ScriptDrawingsLayer } from './script-drawings-layer';
import { SCALE, SCROLL, suspendInteraction } from './interaction';
import { CountdownLayer } from './countdown-layer';
import type {
  DrawingEvent,
  DrawingPatch,
  DrawingStyle,
  Drawing,
  IntervalKind,
  MagnetMode,
  ToolId,
} from './drawings/model';

type AnySeries = ISeriesApi<SeriesType>;

interface StudyState {
  spec: StudySpec;
  series: Map<string, AnySeries>;
  pane: IPaneApi<Time> | null;
  priceLines: IPriceLine[];
  /** Script lines/labels/boxes, on the first plot (or an invisible anchor series). */
  drawLayer: ScriptDrawingsLayer;
  /** What the series currently show; null before the first send. */
  rendered: StudySnapshot | null;
}

/** Bars shown when a chart (re)loads, and empty slots kept right of the last one. */
const INITIAL_BARS = 180;
const RIGHT_PAD_BARS = 5;

/** Series key of the invisible series a drawing-only script draws on. */
const ANCHOR_ID = '__anchor';

/** Height of a separate study pane relative to the price pane (stretch factor 1). */
const STUDY_PANE_STRETCH = 0.3;

/** ChartCore backed by Lightweight Charts v5 (Apache-2.0, © TradingView, Inc.). */
export class LwcChart implements ChartCore {
  private readonly chart: IChartApi;
  private series: AnySeries;
  private kind: SeriesKind = 'candles';
  private bars: Bar[] = [];
  private byTime = new Map<number, Bar>();
  private theme: ChartTheme;
  private seriesStyle: SeriesStyle = {};
  private grid = { vert: true, horz: true };
  private precision = 2;
  private readonly studies = new Map<string, StudyState>();
  /** Bumped whenever history is replaced or prepended (see planStudyUpdate). */
  private generation = 0;
  private destroyed = false;
  private readonly drawings: DrawingLayer;
  private readonly profile: ProfileLayer;
  private readonly compares = new Map<string, { series: AnySeries; bars: Bar[] }>();
  private priceLineSpecs: readonly PriceLineSpec[] = [];
  private markerSpecs: readonly MarkerSpec[] = [];
  private markers: ISeriesMarkersPluginApi<Time> | null = null;
  /** >0 while the chart moves itself (data loads, sync setters): don't report those. */
  private programmatic = 0;
  private priceLines: IPriceLine[] = [];
  private readonly lineDragListeners = new Set<(e: PriceLineDrag) => void>();
  private readonly container: HTMLElement;
  private readonly unbindLineDrag: () => void;
  private readonly heikinAshi: ChartOptions['heikinAshi'];
  private readonly countdown: CountdownLayer;
  private scale: ScaleOptions = { mode: 'normal', invert: false };

  constructor(container: HTMLElement, options: ChartOptions) {
    this.theme = options.theme;
    this.heikinAshi = options.heikinAshi;
    this.chart = createChart(container, {
      autoSize: true,
      timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 8 },
      crosshair: { mode: 0 },
      handleScroll: SCROLL,
      handleScale: SCALE,
    });
    this.setTimeZone(options.timeZone ?? 'local');
    this.applyTheme();
    this.series = this.createSeries();
    this.drawings = new DrawingLayer(this.layerColors());
    // The magnet snaps to what is drawn: Heikin Ashi values only when that's the chart type.
    this.drawings.setDisplayedBars(() =>
      this.kind === 'heikin-ashi' ? this.transformed() : this.bars,
    );
    this.series.attachPrimitive(this.drawings);
    this.profile = new ProfileLayer(this.profileColors());
    this.series.attachPrimitive(this.profile);
    this.countdown = new CountdownLayer();
    this.series.attachPrimitive(this.countdown);
    this.container = container;
    this.unbindLineDrag = this.bindLineDrag();
  }

  onPriceLineDrag(callback: (e: PriceLineDrag) => void): Unsubscribe {
    this.lineDragListeners.add(callback);
    return () => this.lineDragListeners.delete(callback);
  }

  /** Index of the draggable price line within grab distance of a viewport point. */
  private lineAt(clientX: number, clientY: number): number {
    const el = paneContentElement(this.series.getPane());
    if (!el) return -1;
    const r = el.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    if (x < 0 || x > this.chart.timeScale().width() || y < 0 || y > r.height) return -1;
    let best = -1;
    let bestDist = 6; // px
    this.priceLineSpecs.forEach((spec, i) => {
      if (!spec.draggable) return;
      const line = this.priceLines[i];
      const yy = line ? this.series.priceToCoordinate(line.options().price) : null;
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
   * Own pointer handling (capture phase, ahead of LWC and the drawing layer): grabbing a
   * draggable line suspends chart scrolling until release.
   */
  private bindLineDrag(): () => void {
    const root = this.container;
    let drag: { i: number; pointer: number; release: () => void } | null = null;
    const priceAt = (clientY: number) => {
      const el = paneContentElement(this.series.getPane());
      if (!el) return null;
      return this.series.coordinateToPrice(clientY - el.getBoundingClientRect().top);
    };
    const emit = (e: PriceLineDrag) => this.lineDragListeners.forEach((l) => l(e));
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || this.destroyed) return;
      const i = this.lineAt(e.clientX, e.clientY);
      if (i < 0) return;
      e.preventDefault();
      e.stopPropagation();
      drag = { i, pointer: e.pointerId, release: suspendInteraction(this.chart) };
      root.setPointerCapture?.(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag) {
        if (e.buttons === 0)
          root.style.cursor = this.lineAt(e.clientX, e.clientY) >= 0 ? 'ns-resize' : '';
        return;
      }
      e.stopPropagation();
      const price = priceAt(e.clientY);
      const spec = this.priceLineSpecs[drag.i];
      if (price === null || !spec) return;
      this.priceLines[drag.i]?.applyOptions({ price });
      emit({ id: spec.id, price, phase: 'move' });
    };
    const up = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      e.stopPropagation();
      const spec = this.priceLineSpecs[drag.i];
      const line = this.priceLines[drag.i];
      drag.release();
      drag = null;
      root.releasePointerCapture?.(e.pointerId);
      if (spec && line) emit({ id: spec.id, price: line.options().price, phase: 'end' });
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

  /**
   * Time zone of the time axis and crosshair label ('local' = the browser's). Tick labels
   * are formatted in it too; the default formatter would show UTC on the axis.
   */
  setTimeZone(zone: string): void {
    const timeZone = zone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone;
    let full: Intl.DateTimeFormat;
    try {
      full = new Intl.DateTimeFormat(undefined, {
        timeZone,
        dateStyle: 'medium',
        timeStyle: 'short',
      });
    } catch {
      return; // unknown zone: keep the current one
    }
    const part = (opts: Intl.DateTimeFormatOptions) => {
      const f = new Intl.DateTimeFormat(undefined, { timeZone, ...opts });
      return (t: number) => f.format(new Date(t * 1000));
    };
    const year = part({ year: 'numeric' });
    const month = part({ month: 'short' });
    const day = part({ day: 'numeric' });
    const time = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const seconds = part({
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    this.chart.applyOptions({
      localization: { timeFormatter: (t: number) => full.format(new Date((t as number) * 1000)) },
      timeScale: {
        tickMarkFormatter: (t: Time, type: TickMarkType) => {
          const s = t as number;
          switch (type) {
            case TickMarkType.Year:
              return year(s);
            case TickMarkType.Month:
              return month(s);
            case TickMarkType.DayOfMonth:
              return day(s);
            case TickMarkType.TimeWithSeconds:
              return seconds(s);
            default:
              return time(s);
          }
        },
      },
    });
  }

  setDrawingIntervalKind(kind: IntervalKind | null): void {
    this.drawings.setIntervalKind(kind);
  }

  resetView(): void {
    this.chart.priceScale('right').applyOptions({ autoScale: true });
    this.fitContent();
  }

  setBarCountdown(closeOf: ((barTime: number) => number) | null): void {
    this.countdown.setCloseTime(closeOf);
    this.updateCountdown();
  }

  private updateCountdown(): void {
    const last = this.bars.at(-1);
    this.countdown.setLast(
      last ? { time: last.time, price: last.close, up: last.close >= last.open } : null,
    );
  }

  setSeriesKind(kind: SeriesKind): void {
    if (kind === this.kind) return;
    if (kind === 'heikin-ashi' && !this.heikinAshi)
      throw new Error('heikinAshi transform not provided');
    // The drawing layer lives on the price series: move it, or it dies with the old one.
    this.series.detachPrimitive(this.drawings);
    this.series.detachPrimitive(this.profile);
    this.series.detachPrimitive(this.countdown);
    this.markers?.detach();
    // Add the new series before removing the old one: LWC drops a pane once it is empty,
    // and separate-pane studies would then slide up into the main pane.
    const old = this.series;
    this.kind = kind;
    this.series = this.createSeries();
    this.chart.removeSeries(old);
    this.series.setSeriesOrder(0); // under overlay studies, like the original
    this.series.setData(this.toData(this.bars));
    this.series.attachPrimitive(this.drawings);
    this.series.attachPrimitive(this.profile);
    this.series.attachPrimitive(this.countdown);
    this.priceLines = []; // they died with the old series
    this.setPriceLines(this.priceLineSpecs);
    this.markers = null;
    this.setMarkers(this.markerSpecs);
  }

  setBars(bars: readonly Bar[]): void {
    this.generation++;
    this.bars = [...bars];
    this.reindex();
    this.quietly(() => {
      // The time scale is the union of every series' times: study data from the previous
      // history (another interval/symbol) would widen it until the studies recompute, and
      // a fitContent now would leave the chart zoomed out. Studies redraw next frame.
      for (const state of this.studies.values()) {
        for (const s of state.series.values()) s.setData([]);
        state.rendered = null;
      }
      this.series.setData(this.toData(this.bars));
      // Baseline: the level is the first loaded bar's close.
      if (this.kind === 'baseline') this.series.applyOptions(this.seriesColors());
    });
    this.drawings.setBars(this.bars);
    this.updateCountdown();
  }

  prependBars(bars: readonly Bar[]): void {
    const first = this.bars[0]?.time ?? Infinity;
    const older = bars.filter((b) => b.time < first);
    if (older.length === 0) return;
    // setData resets the viewport; shift the logical range by the number of new bars.
    const range = this.chart.timeScale().getVisibleLogicalRange();
    this.generation++;
    this.bars = [...older, ...this.bars];
    this.reindex();
    this.quietly(() => {
      this.series.setData(this.toData(this.bars));
      // Baseline: the level is the first loaded bar's close.
      if (this.kind === 'baseline') this.series.applyOptions(this.seriesColors());
      if (range) {
        this.chart
          .timeScale()
          .setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length });
      }
    });
    this.drawings.setBars(this.bars);
  }

  updateBar(bar: Bar): void {
    const last = this.bars.at(-1);
    if (last && bar.time < last.time) return; // stale; LWC would throw
    if (last && bar.time === last.time) {
      this.bars[this.bars.length - 1] = bar;
      this.drawings.barsChanged();
    } else {
      this.bars.push(bar);
      this.drawings.setBars(this.bars); // a new slot: the time map changed
    }
    this.byTime.set(bar.time, bar);
    // Heikin Ashi is recursive, so the last HA bar depends on the whole history.
    const source = this.kind === 'heikin-ashi' ? this.transformed().slice(-1) : [bar];
    const [point] = this.toData(source, false);
    if (point) this.series.update(point);
    this.updateCountdown();
  }

  setPricePrecision(precision: number): void {
    this.precision = precision;
    this.series.applyOptions({ priceFormat: this.priceFormat() });
  }

  setTheme(theme: ChartTheme): void {
    this.theme = theme;
    this.applyTheme();
    this.series.applyOptions(this.seriesColors());
    this.drawings.setColors(this.layerColors());
    this.profile.set(null, this.profileColors());
  }

  setVolumeProfile(profile: ProfileData | null): void {
    if (!this.destroyed) this.profile.set(profile);
  }

  visibleBarRange(): { from: number; to: number } | null {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    const n = this.bars.length;
    if (!r || n === 0) return null;
    const from = Math.max(0, Math.floor(r.from));
    const to = Math.min(n - 1, Math.ceil(r.to));
    return from > to ? null : { from, to };
  }

  onVisibleBarsChange(callback: () => void): Unsubscribe {
    const ts = this.chart.timeScale();
    ts.subscribeVisibleLogicalRangeChange(callback);
    return () => ts.unsubscribeVisibleLogicalRangeChange(callback);
  }

  timeAtClient(clientX: number, clientY: number): number | null {
    const el = paneContentElement(this.series.getPane());
    if (!el || this.bars.length === 0) return null;
    const r = el.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    if (x < 0 || y < 0 || x > this.chart.timeScale().width() || y > r.height) return null;
    const logical = this.chart.timeScale().coordinateToLogical(x);
    if (logical === null) return null;
    const i = Math.min(this.bars.length - 1, Math.max(0, Math.round(logical)));
    return this.bars[i]!.time;
  }

  setCompare(id: string, bars: readonly Bar[], color: string): void {
    if (this.destroyed) return;
    let entry = this.compares.get(id);
    if (!entry) {
      const series = this.chart.addSeries(LineSeries, {
        color,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        crosshairMarkerVisible: false,
      }) as AnySeries;
      entry = { series, bars: [] };
      this.compares.set(id, entry);
      this.updateScaleMode();
    }
    entry.series.applyOptions({ color });
    entry.bars = [...bars];
    this.quietly(() => entry.series.setData(entry.bars.map(lineOf)));
  }

  prependCompare(id: string, bars: readonly Bar[]): void {
    const entry = this.compares.get(id);
    if (!entry) return;
    const first = entry.bars[0]?.time ?? Infinity;
    const older = bars.filter((b) => b.time < first);
    if (older.length === 0) return;
    entry.bars = [...older, ...entry.bars];
    this.quietly(() => entry.series.setData(entry.bars.map(lineOf)));
  }

  updateCompare(id: string, bar: Bar): void {
    const entry = this.compares.get(id);
    const last = entry?.bars.at(-1);
    if (!entry || (last && bar.time < last.time)) return;
    if (last && bar.time === last.time) entry.bars[entry.bars.length - 1] = bar;
    else entry.bars.push(bar);
    entry.series.update(lineOf(bar));
  }

  removeCompare(id: string): void {
    const entry = this.compares.get(id);
    if (!entry || this.destroyed) return;
    this.chart.removeSeries(entry.series);
    this.compares.delete(id);
    this.updateScaleMode();
  }

  setScale(scale: ScaleOptions): void {
    this.scale = scale;
    this.updateScaleMode();
  }

  async snapshot(): Promise<Blob | null> {
    const canvas = this.chart.takeScreenshot();
    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
  }

  /** The user's scale; percent while comparing (all series start at 0% at the left edge). */
  private updateScaleMode(): void {
    const mode =
      this.compares.size > 0
        ? PriceScaleMode.Percentage
        : {
            normal: PriceScaleMode.Normal,
            log: PriceScaleMode.Logarithmic,
            percent: PriceScaleMode.Percentage,
            indexed: PriceScaleMode.IndexedTo100,
          }[this.scale.mode];
    this.chart.priceScale('right').applyOptions({ mode, invertScale: this.scale.invert });
  }

  private profileColors() {
    const t = this.theme;
    return { inside: t.profileInside, outside: t.profileOutside, poc: t.profilePoc };
  }

  setDrawingTool(tool: ToolId | null): void {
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

  setMagnet(mode: MagnetMode | boolean): void {
    this.drawings.setMagnet(mode);
  }

  onDrawingEvent(callback: (e: DrawingEvent) => void): Unsubscribe {
    return this.drawings.onEvent(callback);
  }

  onCrosshairTime(callback: (time: number | null) => void): Unsubscribe {
    const handler = (p: MouseEventParams<Time>) => {
      if (!p.sourceEvent) return; // set by setCrosshairTime, not the user
      callback(typeof p.time === 'number' ? p.time : null);
    };
    this.chart.subscribeCrosshairMove(handler);
    return () => this.chart.unsubscribeCrosshairMove(handler);
  }

  setCrosshairTime(time: number | null): void {
    if (this.destroyed) return;
    const bar = time === null ? undefined : this.barAtOrBefore(time);
    if (!bar) {
      this.chart.clearCrosshairPosition();
      return;
    }
    // Another chart's interval may differ: snap to the bar that contains `time`.
    this.chart.setCrosshairPosition(bar.close, bar.time as UTCTimestamp, this.series);
  }

  onVisibleTimeRangeChange(callback: (range: TimeRange) => void): Unsubscribe {
    const ts = this.chart.timeScale();
    const handler = () => {
      if (this.programmatic > 0) return;
      const r = ts.getVisibleRange();
      if (r && typeof r.from === 'number' && typeof r.to === 'number')
        callback({ from: r.from, to: r.to });
    };
    ts.subscribeVisibleTimeRangeChange(handler);
    return () => ts.unsubscribeVisibleTimeRangeChange(handler);
  }

  setVisibleTimeRange(range: TimeRange): void {
    if (this.destroyed || this.bars.length === 0) return;
    this.quietly(() =>
      this.chart
        .timeScale()
        .setVisibleRange({ from: range.from as UTCTimestamp, to: range.to as UTCTimestamp }),
    );
  }

  /** Runs a chart mutation whose visible-range changes must not be reported as user moves. */
  private quietly(fn: () => void): void {
    this.programmatic++;
    try {
      fn();
    } finally {
      // LWC reports range changes asynchronously (next frame): release after it.
      requestAnimationFrame(() => requestAnimationFrame(() => this.programmatic--));
    }
  }

  private barAtOrBefore(time: number): Bar | undefined {
    const b = this.bars;
    if (b.length === 0 || time < b[0]!.time) return undefined;
    let lo = 0;
    let hi = b.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (b[mid]!.time <= time) lo = mid;
      else hi = mid - 1;
    }
    return b[lo];
  }

  setMarkers(markers: readonly MarkerSpec[]): void {
    if (this.destroyed) return;
    this.markerSpecs = markers;
    const data = [...markers]
      .sort((a, b) => a.time - b.time)
      .map((m) => ({ ...m, time: m.time as UTCTimestamp }));
    if (!this.markers) {
      if (data.length === 0) return;
      this.markers = createSeriesMarkers(this.series, data);
    } else {
      this.markers.setMarkers(data);
    }
  }

  setPriceLines(lines: readonly PriceLineSpec[]): void {
    if (this.destroyed) return;
    for (const l of this.priceLines) this.series.removePriceLine(l);
    this.priceLineSpecs = lines;
    this.priceLines = lines.map((l) =>
      this.series.createPriceLine({
        price: l.price,
        color: l.color,
        title: l.title,
        lineWidth: l.lineWidth ?? 1,
        lineStyle: l.dashed ? LineStyle.Dashed : LineStyle.Solid,
        axisLabelVisible: true,
      }),
    );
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

  /**
   * Initial view: the latest bars at a readable width. Fitting a whole long history packs
   * 1000 candles (or renko bricks) into ~1px each; older bars are a scroll away.
   */
  fitContent(): void {
    const n = this.bars.length;
    this.quietly(() =>
      n > INITIAL_BARS
        ? this.chart
            .timeScale()
            .setVisibleLogicalRange({ from: n - INITIAL_BARS, to: n - 1 + RIGHT_PAD_BARS })
        : this.chart.timeScale().fitContent(),
    );
  }

  onNearStart(callback: () => void, threshold = 50): Unsubscribe {
    const handler = (range: LogicalRange | null) => {
      if (range && this.bars.length > 0 && range.from < threshold) callback();
    };
    const ts = this.chart.timeScale();
    ts.subscribeVisibleLogicalRangeChange(handler);
    return () => ts.unsubscribeVisibleLogicalRangeChange(handler);
  }

  onCrosshairBar(callback: (bar: Bar | null) => void): Unsubscribe {
    const handler = (p: MouseEventParams<Time>) => {
      callback(typeof p.time === 'number' ? (this.byTime.get(p.time) ?? null) : null);
    };
    this.chart.subscribeCrosshairMove(handler);
    return () => this.chart.unsubscribeCrosshairMove(handler);
  }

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

    if (prevSpec !== spec) {
      if ((prevSpec.precision ?? 2) !== (spec.precision ?? 2)) {
        for (const s of state.series.values())
          s.applyOptions({ priceFormat: studyPriceFormat(spec) });
      }
      spec.levels?.forEach((level, i) => {
        if (prevSpec.levels?.[i]?.color !== level.color)
          state.priceLines[i]?.applyOptions({ color: level.color });
      });
    }

    for (const line of spec.lines) {
      const series = state.series.get(line.id);
      if (!series) continue;
      if (colorsChanged) series.applyOptions({ color: line.color });
      const point = (i: number) => {
        const time = this.bars[i]!.time as UTCTimestamp;
        const v = line.values[i]!;
        if (!Number.isFinite(v)) return { time };
        // LWC line series join across whitespace, and a segment takes the color of its
        // starting point: hide the bridge by making the last point before a gap transparent.
        if (
          line.kind === 'line' &&
          i + 1 < line.values.length &&
          !Number.isFinite(line.values[i + 1]!)
        ) {
          return { time, value: v, color: 'transparent' };
        }
        const color = line.colors?.[i];
        return color ? { time, value: v, color } : { time, value: v };
      };
      const last = this.bars.length - 1;
      if (plan === 'tail') {
        series.update(point(last));
      } else if (plan === 'append') {
        // Replace the previous last point with its final value, then append the new bar.
        series.update(point(last - 1));
        series.update(point(last));
      } else {
        series.setData(this.bars.map((_, i) => point(i)));
      }
    }
    const anchor = state.series.get(ANCHOR_ID);
    if (anchor) this.feedAnchor(anchor, spec, plan);
    state.spec = spec;
    state.rendered = next;
  }

  /**
   * Price-to-pixel mapping needs data on the series, so the invisible anchor of a
   * drawing-only script carries the closes (overlay: already on that scale) or, in its own
   * pane, a constant inside the drawn range.
   */
  private feedAnchor(anchor: AnySeries, spec: StudySpec, plan: 'tail' | 'append' | 'full'): void {
    let constant = NaN;
    if (spec.pane === 'separate') {
      const d = spec.drawings;
      const ps = [
        ...(d?.lines.flatMap((l) => [l.p1, l.p2]) ?? []),
        ...(d?.labels.map((l) => l.p) ?? []),
        ...(d?.boxes.flatMap((b) => [b.top, b.bottom]) ?? []),
      ];
      if (ps.length) constant = (Math.min(...ps) + Math.max(...ps)) / 2;
    }
    const point = (i: number) => {
      const b = this.bars[i]!;
      const value = spec.pane === 'separate' ? constant : b.close;
      const time = b.time as UTCTimestamp;
      return Number.isFinite(value) ? { time, value } : { time };
    };
    const last = this.bars.length - 1;
    if (plan === 'full' || spec.pane === 'separate')
      anchor.setData(this.bars.map((_, i) => point(i)));
    else {
      if (plan === 'append') anchor.update(point(last - 1));
      anchor.update(point(last));
    }
  }

  removeStudy(id: string): void {
    const state = this.studies.get(id);
    if (!state || this.destroyed) return;
    for (const s of state.series.values()) this.chart.removeSeries(s);
    if (state.pane) {
      const index = state.pane.paneIndex();
      if (index > 0 && this.chart.panes()[index]?.getSeries().length === 0) {
        this.chart.removePane(index);
      }
    }
    this.studies.delete(id);
  }

  destroy(): void {
    this.destroyed = true;
    this.unbindLineDrag();
    this.lineDragListeners.clear();
    this.chart.remove();
  }

  private createStudy(spec: StudySpec): StudyState {
    const pane = spec.pane === 'separate' ? this.chart.addPane() : null;
    pane?.setStretchFactor(STUDY_PANE_STRETCH);
    const paneIndex = pane ? pane.paneIndex() : 0;
    const series = new Map<string, AnySeries>();
    const priceFormat = studyPriceFormat(spec);
    for (const line of spec.lines) {
      const common = {
        color: line.color,
        priceFormat,
        priceLineVisible: false,
        lastValueVisible: true,
        title: '',
      };
      const s =
        line.kind === 'histogram'
          ? this.chart.addSeries(HistogramSeries, common, paneIndex)
          : this.chart.addSeries(
              LineSeries,
              { ...common, lineWidth: line.lineWidth ?? 1, crosshairMarkerVisible: false },
              paneIndex,
            );
      series.set(line.id, s as AnySeries);
    }
    // A script that only draws still needs a series on the right scale to draw on.
    if (spec.lines.length === 0) {
      const anchor = this.chart.addSeries(
        LineSeries,
        {
          color: 'rgba(0,0,0,0)',
          priceFormat,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          title: '',
        },
        paneIndex,
      );
      series.set(ANCHOR_ID, anchor as AnySeries);
    }
    const host = series.get(spec.lines[0]?.id ?? ANCHOR_ID)!;
    const drawLayer = new ScriptDrawingsLayer((t) => this.drawings.timeToX(t), '#ffffff');
    host.attachPrimitive(drawLayer);
    const firstLine = series.get(spec.lines[0]?.id ?? '');
    const priceLines = firstLine
      ? (spec.levels ?? []).map((level) =>
          firstLine.createPriceLine({
            price: level.price,
            color: level.color,
            lineStyle: LineStyle.Dashed,
            lineWidth: 1,
            axisLabelVisible: false,
          }),
        )
      : [];
    const state: StudyState = { spec, series, pane, priceLines, drawLayer, rendered: null };
    this.studies.set(spec.id, state);
    return state;
  }

  private transformed(): Bar[] {
    return this.heikinAshi ? this.heikinAshi(this.bars) : this.bars;
  }

  private reindex(): void {
    this.byTime = new Map(this.bars.map((b) => [b.time, b]));
  }

  private priceFormat() {
    return { type: 'price' as const, precision: this.precision, minMove: 10 ** -this.precision };
  }

  private applyTheme(): void {
    const t = this.theme;
    this.countdown?.setColors({ up: t.up, down: t.down, text: '#ffffff' });
    this.chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: t.background },
        textColor: t.text,
        // A quiet divider between panes (the default is a bright line).
        panes: { separatorColor: t.grid, separatorHoverColor: t.line },
      },
      grid: {
        vertLines: { color: t.grid, visible: this.grid.vert },
        horzLines: { color: t.grid, visible: this.grid.horz },
      },
    });
  }

  setProfileProvider(
    provider:
      ((from: number, to: number, rows: number, valueArea: number) => ProfileData | null) | null,
  ): void {
    this.drawings.setProfileProvider(provider);
  }

  setGrid(grid: { vert: boolean; horz: boolean }): void {
    this.grid = { ...grid };
    this.chart.applyOptions({
      grid: { vertLines: { visible: grid.vert }, horzLines: { visible: grid.horz } },
    });
  }

  visiblePriceRange(): { from: number; to: number } | null {
    const r = this.series.priceScale().getVisibleRange();
    return r ? { from: r.from, to: r.to } : null;
  }

  setSeriesStyle(style: SeriesStyle): void {
    this.seriesStyle = { ...style };
    this.series.applyOptions(this.seriesColors() as never);
  }

  private seriesColors() {
    const base: Record<string, unknown> = { ...this.styledColors() };
    const st = this.seriesStyle;
    const candle = ['candles', 'heikin-ashi', 'range', 'hollow-candles'].includes(this.kind);
    if (!candle) {
      if (st.lineWidth && ('color' in base || 'lineColor' in base)) base.lineWidth = st.lineWidth;
      return base;
    }
    if (st.bodyVisible === false) {
      base.upColor = 'rgba(0,0,0,0)';
      base.downColor = 'rgba(0,0,0,0)';
      // Without bodies the outline carries the candle.
      base.borderVisible = true;
      base.borderUpColor = base.wickUpColor;
      base.borderDownColor = base.wickDownColor;
    } else if (st.borderVisible !== undefined) {
      base.borderVisible = st.borderVisible;
      base.borderUpColor ??= base.wickUpColor;
      base.borderDownColor ??= base.wickDownColor;
    }
    if (st.wickVisible !== undefined) base.wickVisible = st.wickVisible;
    return base;
  }

  /** Theme colors with the user's up/down/line colors swapped in. */
  private styledColors() {
    const st = this.seriesStyle;
    const t = {
      ...this.theme,
      ...(st.upColor ? { up: st.upColor } : {}),
      ...(st.downColor ? { down: st.downColor } : {}),
      ...(st.lineColor ? { line: st.lineColor } : {}),
    };
    switch (this.kind) {
      case 'hollow-candles':
        // Rising candles drawn as outlines, falling ones filled (like most terminals).
        return {
          upColor: 'rgba(0,0,0,0)',
          downColor: t.down,
          borderVisible: true,
          borderUpColor: t.up,
          borderDownColor: t.down,
          wickUpColor: t.up,
          wickDownColor: t.down,
        };
      case 'line-markers':
        return { color: t.line, pointMarkersVisible: true, pointMarkersRadius: 2 };
      case 'step-line':
        return { color: t.line, lineType: LineType.WithSteps };
      case 'baseline':
        return {
          topLineColor: t.up,
          bottomLineColor: t.down,
          topFillColor1: withAlpha(t.up, 0.28),
          topFillColor2: withAlpha(t.up, 0.05),
          bottomFillColor1: withAlpha(t.down, 0.05),
          bottomFillColor2: withAlpha(t.down, 0.28),
          baseValue: { type: 'price' as const, price: this.bars[0]?.close ?? 0 },
        };
      case 'columns':
        return { color: t.line };
      case 'candles':
      case 'heikin-ashi':
      case 'range':
        return {
          upColor: t.up,
          downColor: t.down,
          wickUpColor: t.up,
          wickDownColor: t.down,
          borderVisible: false,
        };
      // Bricks/columns/lines: bodies only, outlined so adjacent bricks stay distinct.
      case 'renko':
      case 'line-break':
      case 'kagi':
      case 'pnf':
        return {
          upColor: t.up,
          downColor: t.down,
          borderVisible: true,
          borderUpColor: t.background,
          borderDownColor: t.background,
          wickVisible: false,
        };
      case 'bars':
        return { upColor: t.up, downColor: t.down };
      case 'line':
        return { color: t.line };
      case 'area':
        return { lineColor: t.line, topColor: t.areaTop, bottomColor: t.areaBottom };
    }
  }

  private createSeries(): AnySeries {
    const def = {
      candles: CandlestickSeries,
      'heikin-ashi': CandlestickSeries,
      renko: CandlestickSeries,
      'line-break': CandlestickSeries,
      kagi: CandlestickSeries,
      pnf: CandlestickSeries,
      range: CandlestickSeries,
      'hollow-candles': CandlestickSeries,
      'line-markers': LineSeries,
      'step-line': LineSeries,
      baseline: BaselineSeries,
      columns: HistogramSeries,
      bars: BarSeries,
      line: LineSeries,
      area: AreaSeries,
    }[this.kind];
    return this.chart.addSeries(def as typeof CandlestickSeries, {
      ...this.seriesColors(),
      priceFormat: this.priceFormat(),
    }) as AnySeries;
  }

  /** Series points; `transform` applies the Heikin Ashi transform for full-history calls. */
  private toData(bars: readonly Bar[], transform = true) {
    const valueOnly = VALUE_KINDS.has(this.kind);
    const src =
      transform && this.kind === 'heikin-ashi' && this.heikinAshi ? this.heikinAshi(bars) : bars;
    if (this.kind === 'columns') {
      const { up, down } = this.theme;
      return src.map((b) => ({
        time: b.time as UTCTimestamp,
        value: b.close,
        color: b.close >= b.open ? up : down,
      }));
    }
    return src.map((b) =>
      valueOnly
        ? { time: b.time as UTCTimestamp, value: b.close }
        : { time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close },
    );
  }
}

/** Kinds drawn from closes only. */
const VALUE_KINDS: ReadonlySet<SeriesKind> = new Set([
  'line',
  'area',
  'line-markers',
  'step-line',
  'baseline',
  'columns',
]);

/** `rgba(r, g, b, a)` / `rgb(...)` with a new alpha (theme colors are resolved rgba). */
function withAlpha(color: string, alpha: number): string {
  const m = color.match(/rgba?\(([^)]+)\)/);
  if (!m) return color;
  const [r, g, b] = m[1]!.split(',').map((x) => x.trim());
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function studyPriceFormat(spec: StudySpec) {
  if (spec.format === 'volume') return { type: 'volume' as const, precision: 2 };
  const precision = spec.precision ?? 2;
  return { type: 'price' as const, precision, minMove: 10 ** -precision };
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

function lineOf(b: Bar) {
  return { time: b.time as UTCTimestamp, value: b.close };
}
