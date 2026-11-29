import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  ColorType,
  LineSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type LogicalRange,
  type MouseEventParams,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Bar } from '@repo/types';
import type { ChartCore, ChartOptions, ChartTheme, SeriesKind, Unsubscribe } from './types';

type AnySeries = ISeriesApi<SeriesType>;

/** ChartCore backed by Lightweight Charts v5 (Apache-2.0, © TradingView, Inc.). */
export class LwcChart implements ChartCore {
  private readonly chart: IChartApi;
  private series: AnySeries;
  private kind: SeriesKind = 'candles';
  private bars: Bar[] = [];
  private byTime = new Map<number, Bar>();
  private theme: ChartTheme;
  private precision = 2;

  constructor(container: HTMLElement, options: ChartOptions) {
    this.theme = options.theme;
    const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const fmt = new Intl.DateTimeFormat(undefined, {
      timeZone,
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    this.chart = createChart(container, {
      autoSize: true,
      localization: { timeFormatter: (t: number) => fmt.format(new Date(t * 1000)) },
      timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 8 },
      crosshair: { mode: 0 },
    });
    this.applyTheme();
    this.series = this.createSeries();
  }

  setSeriesKind(kind: SeriesKind): void {
    if (kind === this.kind) return;
    this.chart.removeSeries(this.series);
    this.kind = kind;
    this.series = this.createSeries();
    this.series.setData(this.toData(this.bars));
  }

  setBars(bars: readonly Bar[]): void {
    this.bars = [...bars];
    this.reindex();
    this.series.setData(this.toData(this.bars));
  }

  prependBars(bars: readonly Bar[]): void {
    const first = this.bars[0]?.time ?? Infinity;
    const older = bars.filter((b) => b.time < first);
    if (older.length === 0) return;
    // setData resets the viewport; shift the logical range by the number of new bars.
    const range = this.chart.timeScale().getVisibleLogicalRange();
    this.bars = [...older, ...this.bars];
    this.reindex();
    this.series.setData(this.toData(this.bars));
    if (range) {
      this.chart
        .timeScale()
        .setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length });
    }
  }

  updateBar(bar: Bar): void {
    const last = this.bars.at(-1);
    if (last && bar.time < last.time) return; // stale; LWC would throw
    if (last && bar.time === last.time) this.bars[this.bars.length - 1] = bar;
    else this.bars.push(bar);
    this.byTime.set(bar.time, bar);
    const [point] = this.toData([bar]);
    if (point) this.series.update(point);
  }

  setPricePrecision(precision: number): void {
    this.precision = precision;
    this.series.applyOptions({ priceFormat: this.priceFormat() });
  }

  setTheme(theme: ChartTheme): void {
    this.theme = theme;
    this.applyTheme();
    this.series.applyOptions(this.seriesColors());
  }

  fitContent(): void {
    this.chart.timeScale().fitContent();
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

  destroy(): void {
    this.chart.remove();
  }

  private reindex(): void {
    this.byTime = new Map(this.bars.map((b) => [b.time, b]));
  }

  private priceFormat() {
    return { type: 'price' as const, precision: this.precision, minMove: 10 ** -this.precision };
  }

  private applyTheme(): void {
    const t = this.theme;
    this.chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: t.background }, textColor: t.text },
      grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
    });
  }

  private seriesColors() {
    const t = this.theme;
    switch (this.kind) {
      case 'candles':
        return {
          upColor: t.up,
          downColor: t.down,
          wickUpColor: t.up,
          wickDownColor: t.down,
          borderVisible: false,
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
      bars: BarSeries,
      line: LineSeries,
      area: AreaSeries,
    }[this.kind];
    return this.chart.addSeries(def as typeof CandlestickSeries, {
      ...this.seriesColors(),
      priceFormat: this.priceFormat(),
    }) as AnySeries;
  }

  private toData(bars: readonly Bar[]) {
    const ohlc = this.kind === 'candles' || this.kind === 'bars';
    return bars.map((b) =>
      ohlc
        ? { time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close }
        : { time: b.time as UTCTimestamp, value: b.close },
    );
  }
}
