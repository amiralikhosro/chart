import type { StudyLine, StudySpec } from '@repo/chart-core';
import type { Bar, Interval } from '@repo/types';
import type { Engine } from './engine';

/** Bars as columns, built once per data change and shared by every indicator. */
export interface Columns {
  time: Float64Array;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  volume: Float64Array;
}

export function toColumns(bars: readonly Bar[]): Columns {
  const n = bars.length;
  const c: Columns = {
    time: new Float64Array(n),
    open: new Float64Array(n),
    high: new Float64Array(n),
    low: new Float64Array(n),
    close: new Float64Array(n),
    volume: new Float64Array(n),
  };
  bars.forEach((b, i) => {
    c.time[i] = b.time;
    c.open[i] = b.open;
    c.high[i] = b.high;
    c.low[i] = b.low;
    c.close[i] = b.close;
    c.volume[i] = b.volume;
  });
  return c;
}

/** Splits a flat line-major engine result into `count` lines. */
export function split(flat: Float64Array, count: number): Float64Array[] {
  const n = flat.length / count;
  return Array.from({ length: count }, (_, i) => flat.subarray(i * n, (i + 1) * n));
}

export interface Palette {
  study: string[];
  up: string;
  down: string;
  upMuted: string;
  downMuted: string;
  guide: string;
}

export interface IndicatorDef {
  id: string;
  name: string;
  short: string;
  pane: 'overlay' | 'separate';
  /** Not meaningful on daily+ bars (VWAP resets each UTC day). */
  intradayOnly?: boolean;
  compute(
    e: Engine,
    c: Columns,
    p: Palette,
    pricePrecision: number,
  ): Omit<StudySpec, 'id' | 'pane'>;
}

const DAILY: Interval[] = ['1D', '1W', '1M'];
export const supports = (d: IndicatorDef, interval: Interval) =>
  !(d.intradayOnly && DAILY.includes(interval));

const line = (
  id: string,
  color: string,
  values: Float64Array,
  lineWidth: StudyLine['lineWidth'] = 1,
): StudyLine => ({
  id,
  kind: 'line',
  color,
  values,
  lineWidth,
});

export const INDICATORS: IndicatorDef[] = [
  {
    id: 'volume',
    name: 'Volume',
    short: 'Vol',
    pane: 'separate',
    compute: (_e, c, p) => ({
      precision: 2,
      lines: [
        {
          id: 'v',
          kind: 'histogram',
          color: p.upMuted,
          values: c.volume,
          colors: Array.from(c.close, (close, i) =>
            close >= c.open[i]! ? p.upMuted : p.downMuted,
          ),
        },
      ],
    }),
  },
  {
    id: 'sma20',
    name: 'Simple Moving Average (20)',
    short: 'SMA 20',
    pane: 'overlay',
    compute: (e, c, p, prec) => ({
      precision: prec,
      lines: [line('v', p.study[0]!, e.sma(c.close, 20), 2)],
    }),
  },
  {
    id: 'ema50',
    name: 'Exponential Moving Average (50)',
    short: 'EMA 50',
    pane: 'overlay',
    compute: (e, c, p, prec) => ({
      precision: prec,
      lines: [line('v', p.study[1]!, e.ema(c.close, 50), 2)],
    }),
  },
  {
    id: 'wma20',
    name: 'Weighted Moving Average (20)',
    short: 'WMA 20',
    pane: 'overlay',
    compute: (e, c, p, prec) => ({
      precision: prec,
      lines: [line('v', p.study[3]!, e.wma(c.close, 20), 2)],
    }),
  },
  {
    id: 'bb',
    name: 'Bollinger Bands (20, 2)',
    short: 'BB 20 2',
    pane: 'overlay',
    compute: (e, c, p, prec) => {
      const [mid, up, lo] = split(e.bollinger(c.close, 20, 2), 3);
      return {
        precision: prec,
        lines: [
          line('mid', p.study[5]!, mid!),
          line('up', p.study[0]!, up!),
          line('lo', p.study[0]!, lo!),
        ],
      };
    },
  },
  {
    id: 'vwap',
    name: 'VWAP (session, UTC)',
    short: 'VWAP',
    pane: 'overlay',
    intradayOnly: true,
    compute: (e, c, p, prec) => ({
      precision: prec,
      lines: [line('v', p.study[2]!, e.vwap(c.time, c.high, c.low, c.close, c.volume), 2)],
    }),
  },
  {
    id: 'rsi14',
    name: 'Relative Strength Index (14)',
    short: 'RSI 14',
    pane: 'separate',
    compute: (e, c, p) => ({
      precision: 2,
      levels: [
        { price: 70, color: p.guide },
        { price: 30, color: p.guide },
      ],
      lines: [line('v', p.study[2]!, e.rsi(c.close, 14), 2)],
    }),
  },
  {
    id: 'macd',
    name: 'MACD (12, 26, 9)',
    short: 'MACD',
    pane: 'separate',
    compute: (e, c, p, prec) => {
      const [m, s, h] = split(e.macd(c.close, 12, 26, 9), 3);
      return {
        precision: Math.max(prec, 2),
        lines: [
          {
            id: 'h',
            kind: 'histogram',
            color: p.upMuted,
            values: h!,
            colors: Array.from(h!, (v) => (v >= 0 ? p.upMuted : p.downMuted)),
          },
          line('m', p.study[0]!, m!, 2),
          line('s', p.study[1]!, s!, 2),
        ],
      };
    },
  },
  {
    id: 'stoch',
    name: 'Stochastic (14, 3, 3)',
    short: 'Stoch',
    pane: 'separate',
    compute: (e, c, p) => {
      const [k, d] = split(e.stochastic(c.high, c.low, c.close, 14, 3, 3), 2);
      return {
        precision: 2,
        levels: [
          { price: 80, color: p.guide },
          { price: 20, color: p.guide },
        ],
        lines: [line('k', p.study[0]!, k!, 2), line('d', p.study[1]!, d!)],
      };
    },
  },
  {
    id: 'atr14',
    name: 'Average True Range (14)',
    short: 'ATR 14',
    pane: 'separate',
    compute: (e, c, p, prec) => ({
      precision: prec,
      lines: [line('v', p.study[4]!, e.atr(c.high, c.low, c.close, 14), 2)],
    }),
  },
  {
    id: 'obv',
    name: 'On-Balance Volume',
    short: 'OBV',
    pane: 'separate',
    compute: (e, c, p) => ({
      precision: 0,
      lines: [line('v', p.study[3]!, e.obv(c.close, c.volume), 2)],
    }),
  },
];

export const INDICATOR_BY_ID = new Map(INDICATORS.map((d) => [d.id, d]));

/** Heikin Ashi bars via the engine (used as the chart's 'heikin-ashi' transform). */
export function heikinAshi(e: Engine, bars: readonly Bar[]): Bar[] {
  const c = toColumns(bars);
  const [o, h, l, cl] = split(e.heikin_ashi(c.open, c.high, c.low, c.close), 4);
  return bars.map((b, i) => ({
    time: b.time,
    open: o![i]!,
    high: h![i]!,
    low: l![i]!,
    close: cl![i]!,
    volume: b.volume,
  }));
}
