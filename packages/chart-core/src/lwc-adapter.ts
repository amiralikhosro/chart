import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  ColorType,
  LineSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type SeriesType,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Bar } from '@repo/types';
import type { ChartCore, ChartOptions, ChartTheme, SeriesKind } from './types';

type AnySeries = ISeriesApi<SeriesType>;

/** ChartCore backed by Lightweight Charts v5 (Apache-2.0, © TradingView, Inc.). */
export class LwcChart implements ChartCore {
  private readonly chart: IChartApi;
  private series: AnySeries;
  private kind: SeriesKind = 'candles';
  private bars: Bar[] = [];
  private theme: ChartTheme;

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
      timeScale: { timeVisible: true, secondsVisible: false },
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
    this.series.setData(this.toData(this.bars));
  }

  updateBar(bar: Bar): void {
    const last = this.bars.at(-1);
    if (last && bar.time < last.time) return; // stale tick; LWC would throw
    if (last && bar.time === last.time) this.bars[this.bars.length - 1] = bar;
    else this.bars.push(bar);
    const [point] = this.toData([bar]);
    if (point) this.series.update(point);
  }

  setTheme(theme: ChartTheme): void {
    this.theme = theme;
    this.applyTheme();
    this.series.applyOptions(this.seriesColors());
  }

  fitContent(): void {
    this.chart.timeScale().fitContent();
  }

  destroy(): void {
    this.chart.remove();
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
    return this.chart.addSeries(def as typeof CandlestickSeries, this.seriesColors()) as AnySeries;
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
