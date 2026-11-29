/**
 * Indicator alerts as ChartScript: each template generates a small script with one
 * `alert(…)` condition, evaluated server-side on closed bars like any script alert.
 */
export interface TemplateParam {
  key: string;
  label: string;
  default: number;
  min?: number;
}

export interface AlertTemplate {
  id: string;
  label: string;
  params: TemplateParam[];
  /** Directions/variants the user picks from. */
  variants: { id: string; label: string }[];
  source: (p: Record<string, number>, variant: string) => string;
  describe: (p: Record<string, number>, variant: string) => string;
}

const len = (key: string, label: string, d: number): TemplateParam => ({
  key,
  label,
  default: d,
  min: 1,
});

export const ALERT_TEMPLATES: AlertTemplate[] = [
  {
    id: 'rsi-level',
    label: 'RSI crosses a level',
    params: [
      len('length', 'RSI length', 14),
      { key: 'level', label: 'Level', default: 70, min: 0 },
    ],
    variants: [
      { id: 'up', label: 'crosses above' },
      { id: 'down', label: 'crosses below' },
    ],
    source: (p, v) => `indicator "RSI ${p.length} alert"
let r = ta.rsi(close, ${p.length})
plot(r, "RSI")
alert(ta.${v === 'up' ? 'crossover' : 'crossunder'}(r, ${p.level}), "RSI(${p.length}) crossed ${v === 'up' ? 'above' : 'below'} ${p.level}")
`,
    describe: (p, v) => `RSI(${p.length}) crosses ${v === 'up' ? 'above' : 'below'} ${p.level}`,
  },
  {
    id: 'macd-signal',
    label: 'MACD crosses its signal',
    params: [len('fast', 'Fast', 12), len('slow', 'Slow', 26), len('signal', 'Signal', 9)],
    variants: [
      { id: 'up', label: 'bullish cross' },
      { id: 'down', label: 'bearish cross' },
    ],
    source: (p, v) => `indicator "MACD alert"
let m = ta.ema(close, ${p.fast}) - ta.ema(close, ${p.slow})
let s = ta.ema(m, ${p.signal})
plot(m, "MACD")
plot(s, "Signal")
alert(ta.${v === 'up' ? 'crossover' : 'crossunder'}(m, s), "MACD ${v === 'up' ? 'bullish' : 'bearish'} cross")
`,
    describe: (p, v) =>
      `MACD(${p.fast},${p.slow},${p.signal}) ${v === 'up' ? 'bullish' : 'bearish'} cross`,
  },
  {
    id: 'price-ma',
    label: 'Price crosses a moving average',
    params: [len('length', 'Length', 50)],
    variants: [
      { id: 'sma-up', label: 'crosses above SMA' },
      { id: 'sma-down', label: 'crosses below SMA' },
      { id: 'ema-up', label: 'crosses above EMA' },
      { id: 'ema-down', label: 'crosses below EMA' },
    ],
    source: (p, v) => {
      const [ma, dir] = v.split('-') as [string, string];
      return `indicator "Price vs ${ma.toUpperCase()} alert" (overlay: true)
let ma = ta.${ma}(close, ${p.length})
plot(ma, "${ma.toUpperCase()}")
alert(ta.${dir === 'up' ? 'crossover' : 'crossunder'}(close, ma), "Price crossed ${dir === 'up' ? 'above' : 'below'} ${ma.toUpperCase()}(${p.length})")
`;
    },
    describe: (p, v) => {
      const [ma, dir] = v.split('-') as [string, string];
      return `Close crosses ${dir === 'up' ? 'above' : 'below'} ${ma.toUpperCase()}(${p.length})`;
    },
  },
  {
    id: 'ma-cross',
    label: 'Moving average crossover',
    params: [len('fast', 'Fast EMA', 50), len('slow', 'Slow EMA', 200)],
    variants: [
      { id: 'up', label: 'golden cross (fast above slow)' },
      { id: 'down', label: 'death cross (fast below slow)' },
    ],
    source: (p, v) => `indicator "EMA cross alert" (overlay: true)
let f = ta.ema(close, ${p.fast})
let s = ta.ema(close, ${p.slow})
plot(f, "Fast")
plot(s, "Slow")
alert(ta.${v === 'up' ? 'crossover' : 'crossunder'}(f, s), "EMA ${p.fast}/${p.slow} ${v === 'up' ? 'golden' : 'death'} cross")
`,
    describe: (p, v) => `EMA(${p.fast}) crosses ${v === 'up' ? 'above' : 'below'} EMA(${p.slow})`,
  },
  {
    id: 'bollinger',
    label: 'Bollinger Band breakout',
    params: [len('length', 'Length', 20), { key: 'mult', label: 'Std dev', default: 2, min: 0.1 }],
    variants: [
      { id: 'up', label: 'closes above the upper band' },
      { id: 'down', label: 'closes below the lower band' },
    ],
    source: (p, v) => `indicator "Bollinger alert" (overlay: true)
let basis = ta.sma(close, ${p.length})
let dev = ${p.mult} * ta.stdev(close, ${p.length})
plot(basis + dev, "Upper")
plot(basis - dev, "Lower")
alert(${v === 'up' ? 'close > basis + dev and close[1] <= basis[1] + dev[1]' : 'close < basis - dev and close[1] >= basis[1] - dev[1]'}, "Close broke ${v === 'up' ? 'above the upper' : 'below the lower'} Bollinger Band")
`,
    describe: (p, v) =>
      `Close breaks ${v === 'up' ? 'above the upper' : 'below the lower'} Bollinger Band(${p.length}, ${p.mult})`,
  },
];

export const TEMPLATE_BY_ID = new Map(ALERT_TEMPLATES.map((t) => [t.id, t]));

export function defaults(t: AlertTemplate): Record<string, number> {
  return Object.fromEntries(t.params.map((p) => [p.key, p.default]));
}
