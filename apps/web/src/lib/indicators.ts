import type { ScriptDrawings, StudyLine, StudySpec } from '@repo/chart-core';
import type { Bar, Interval } from '@repo/types';
import type { Engine } from './engine';
import { DEFAULT_SESSIONS, sessionIds } from './sessions';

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

export interface ParamSpec {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
  step?: number;
}

export type Params = Record<string, number>;

export interface IndicatorDef {
  id: string;
  /** Base name, e.g. "Relative Strength Index". */
  name: string;
  short: string;
  pane: 'overlay' | 'separate';
  params: ParamSpec[];
  /** Not meaningful on daily+ bars (VWAP resets each UTC day). */
  intradayOnly?: boolean;
  /** Many settings (sessions): the legend shows the name only. */
  hideParams?: boolean;
  /** Rendered by the chart's volume-profile layer from the visible bars, not as series. */
  profile?: boolean;
  compute(
    e: Engine,
    c: Columns,
    p: Palette,
    pricePrecision: number,
    params: Params,
  ): Omit<StudySpec, 'id' | 'pane'>;
}

/**
 * A session average over a history that starts mid-session leaves out that session's first
 * bars: it is a different number, so it isn't drawn until the next UTC midnight.
 */
export function wholeSessions(time: ArrayLike<number>, values: Float64Array): Float64Array {
  const first = time[0];
  if (first === undefined || first % 86_400 === 0) return values;
  const midnight = (Math.floor(first / 86_400) + 1) * 86_400;
  for (let i = 0; i < values.length && time[i]! < midnight; i++) values[i] = NaN;
  return values;
}

/** Market sessions as boxes / zones / timeline strips, with names and average lines. */
function sessionDrawings(e: Engine, c: Columns, params: Params): ScriptDrawings {
  const out: ScriptDrawings = { lines: [], labels: [], boxes: [] };
  const mode = params.mode ?? 0;
  const span = mode === 1 ? 'pane' : mode === 2 ? 'strip' : 'price';
  const alpha = (hex: string, a: number) =>
    `${hex}${Math.round(Math.min(1, Math.max(0, a)) * 255)
      .toString(16)
      .padStart(2, '0')}`;
  const opacity = (params.opacity ?? 12) / 100;
  DEFAULT_SESSIONS.forEach((s, row) => {
    if (!params[s.key]) return;
    const ids = sessionIds(c.time, {
      zone: s.zone,
      start: params[`${s.key}Start`] ?? s.start,
      end: params[`${s.key}End`] ?? s.end,
    });
    const flat = e.session_ranges(c.open, c.high, c.low, c.close, ids);
    for (let k = 0; k + 6 < flat.length; k += 7) {
      const t1 = c.time[flat[k]!]!;
      const t2 = c.time[flat[k + 1]!]!;
      const high = flat[k + 3]!;
      const low = flat[k + 4]!;
      out.boxes.push({
        t1,
        t2,
        top: high,
        bottom: low,
        color: alpha(s.color, span === 'strip' ? 0.85 : opacity),
        border: span === 'price' ? alpha(s.color, 0.7) : undefined,
        span,
        row,
      });
      if (params.labels && span !== 'strip')
        out.labels.push({ t: t1, p: high, text: s.name, color: s.color, position: 'above' });
      if (params.average) {
        const avg = flat[k + 6]!;
        out.lines.push({
          t1,
          p1: avg,
          t2,
          p2: avg,
          color: s.color,
          width: 1,
          style: 'dashed',
          extend: 'none',
        });
      }
    }
  });
  return out;
}

const DAILY: Interval[] = ['1D', '3D', '1W', '1M', '3M', '6M', '12M'];
export const supports = (d: IndicatorDef, interval: Interval) =>
  !(d.intradayOnly && DAILY.includes(interval));

/** Params with defaults filled in and values clamped to their ranges. */
export function resolveParams(d: IndicatorDef, params: Partial<Params> = {}): Params {
  const out: Params = {};
  for (const spec of d.params) {
    const v = params[spec.key];
    out[spec.key] =
      typeof v === 'number' && Number.isFinite(v)
        ? Math.min(spec.max, Math.max(spec.min, v))
        : spec.default;
  }
  return out;
}

/** "Relative Strength Index (14)", "Bollinger Bands (20, 2)". */
export function instanceLabel(d: IndicatorDef, params: Params, short = false): string {
  const base = short ? d.short : d.name;
  if (d.hideParams) return base;
  const values = d.params.map((s) => params[s.key] ?? s.default);
  return values.length ? `${base} ${short ? values.join(' ') : `(${values.join(', ')})`}` : base;
}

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

const period = (def: number, max = 500): ParamSpec => ({
  key: 'period',
  label: 'Length',
  default: def,
  min: 1,
  max,
});

export const INDICATORS: IndicatorDef[] = [
  {
    id: 'volume',
    name: 'Volume',
    short: 'Vol',
    pane: 'separate',
    params: [],
    compute: (_e, c, p) => ({
      precision: 2,
      format: 'volume',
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
    id: 'sma',
    name: 'Simple Moving Average',
    short: 'SMA',
    pane: 'overlay',
    params: [period(20)],
    compute: (e, c, p, prec, { period: n }) => ({
      precision: prec,
      lines: [line('v', p.study[0]!, e.sma(c.close, n!), 2)],
    }),
  },
  {
    id: 'ema',
    name: 'Exponential Moving Average',
    short: 'EMA',
    pane: 'overlay',
    params: [period(50)],
    compute: (e, c, p, prec, { period: n }) => ({
      precision: prec,
      lines: [line('v', p.study[1]!, e.ema(c.close, n!), 2)],
    }),
  },
  {
    id: 'wma',
    name: 'Weighted Moving Average',
    short: 'WMA',
    pane: 'overlay',
    params: [period(20)],
    compute: (e, c, p, prec, { period: n }) => ({
      precision: prec,
      lines: [line('v', p.study[3]!, e.wma(c.close, n!), 2)],
    }),
  },
  {
    id: 'bb',
    name: 'Bollinger Bands',
    short: 'BB',
    pane: 'overlay',
    params: [
      period(20),
      { key: 'mult', label: 'StdDev', default: 2, min: 0.1, max: 10, step: 0.1 },
    ],
    compute: (e, c, p, prec, { period: n, mult }) => {
      const [mid, up, lo] = split(e.bollinger(c.close, n!, mult!), 3);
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
    params: [],
    intradayOnly: true,
    compute: (e, c, p, prec) => ({
      precision: prec,
      lines: [
        line(
          'v',
          p.study[2]!,
          wholeSessions(c.time, e.vwap(c.time, c.high, c.low, c.close, c.volume)),
          2,
        ),
      ],
    }),
  },
  {
    id: 'sessions',
    name: 'Market Sessions',
    short: 'Sessions',
    pane: 'overlay',
    hideParams: true,
    intradayOnly: true,
    params: [
      { key: 'mode', label: 'Display: 0 boxes, 1 zones, 2 timeline', default: 0, min: 0, max: 2 },
      ...DEFAULT_SESSIONS.flatMap((s) => [
        { key: s.key, label: `${s.name} (1 on, 0 off)`, default: 1, min: 0, max: 1 },
        {
          key: `${s.key}Start`,
          label: `${s.name} start (HHMM ${s.zone})`,
          default: s.start,
          min: 0,
          max: 2359,
        },
        {
          key: `${s.key}End`,
          label: `${s.name} end (HHMM ${s.zone})`,
          default: s.end,
          min: 0,
          max: 2359,
        },
      ]),
      { key: 'opacity', label: 'Fill opacity %', default: 12, min: 2, max: 60 },
      { key: 'labels', label: 'Session names (1 on, 0 off)', default: 1, min: 0, max: 1 },
      { key: 'average', label: 'Average price line (1 on, 0 off)', default: 0, min: 0, max: 1 },
    ],
    compute: (e, c, _p, prec, params) => ({
      precision: prec,
      lines: [],
      drawings: sessionDrawings(e, c, params),
    }),
  },
  {
    id: 'rsi',
    name: 'Relative Strength Index',
    short: 'RSI',
    pane: 'separate',
    params: [period(14)],
    compute: (e, c, p, _prec, { period: n }) => ({
      precision: 2,
      levels: [
        { price: 70, color: p.guide },
        { price: 30, color: p.guide },
      ],
      lines: [line('v', p.study[2]!, e.rsi(c.close, n!), 2)],
    }),
  },
  {
    id: 'macd',
    name: 'MACD',
    short: 'MACD',
    pane: 'separate',
    params: [
      { key: 'fast', label: 'Fast', default: 12, min: 1, max: 200 },
      { key: 'slow', label: 'Slow', default: 26, min: 1, max: 400 },
      { key: 'signal', label: 'Signal', default: 9, min: 1, max: 200 },
    ],
    compute: (e, c, p, prec, { fast, slow, signal }) => {
      const [m, s, h] = split(e.macd(c.close, fast!, slow!, signal!), 3);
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
    name: 'Stochastic',
    short: 'Stoch',
    pane: 'separate',
    params: [
      { key: 'k', label: '%K length', default: 14, min: 1, max: 200 },
      { key: 'smooth', label: '%K smoothing', default: 3, min: 1, max: 50 },
      { key: 'd', label: '%D smoothing', default: 3, min: 1, max: 50 },
    ],
    compute: (e, c, p, _prec, { k: kp, smooth, d: dp }) => {
      const [k, d] = split(e.stochastic(c.high, c.low, c.close, kp!, smooth!, dp!), 2);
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
    id: 'atr',
    name: 'Average True Range',
    short: 'ATR',
    pane: 'separate',
    params: [period(14)],
    compute: (e, c, p, prec, { period: n }) => ({
      precision: prec,
      lines: [line('v', p.study[4]!, e.atr(c.high, c.low, c.close, n!), 2)],
    }),
  },
  {
    id: 'vpvr',
    name: 'Volume Profile (visible range)',
    short: 'VPVR',
    pane: 'overlay',
    profile: true,
    params: [
      { key: 'rows', label: 'Rows', default: 24, min: 4, max: 200 },
      { key: 'valueArea', label: 'Value area %', default: 70, min: 10, max: 100 },
    ],
    compute: () => ({ lines: [] }),
  },
  {
    id: 'obv',
    name: 'On-Balance Volume',
    short: 'OBV',
    pane: 'separate',
    params: [],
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
