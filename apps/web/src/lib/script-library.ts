/**
 * Classic indicators and example strategies written in ChartScript. They double as the
 * language's examples and its regression suite (every one must compile and produce values:
 * see script-library.test.ts).
 */
export interface LibraryScript {
  id: string;
  name: string;
  category: 'Trend' | 'Momentum' | 'Volatility' | 'Volume' | 'Strategy';
  source: string;
}

const s = (
  id: string,
  name: string,
  category: LibraryScript['category'],
  source: string,
): LibraryScript => ({
  id,
  name,
  category,
  source: source.trim() + '\n',
});

export const SCRIPT_LIBRARY: LibraryScript[] = [
  // ------------------------------------------------------------------ trend
  s(
    'sma',
    'Moving Average (simple)',
    'Trend',
    `
indicator "SMA" (overlay: true)
let len = input.int("Length", 20, min: 1)
plot(ta.sma(close, len), "SMA", color: #2f8cf0)
`,
  ),
  s(
    'ema-ribbon',
    'EMA Ribbon',
    'Trend',
    `
indicator "EMA Ribbon" (overlay: true)
plot(ta.ema(close, 8), "EMA 8", color: #30a46c, width: 1)
plot(ta.ema(close, 21), "EMA 21", color: #f0b429, width: 1)
plot(ta.ema(close, 55), "EMA 55", color: #e5484d, width: 1)
`,
  ),
  s(
    'dema',
    'Double EMA',
    'Trend',
    `
indicator "DEMA" (overlay: true)
let len = input.int("Length", 20, min: 1)
let e1 = ta.ema(close, len)
let e2 = ta.ema(e1, len)
plot(2 * e1 - e2, "DEMA", color: #a855f7)
`,
  ),
  s(
    'tema',
    'Triple EMA',
    'Trend',
    `
indicator "TEMA" (overlay: true)
let len = input.int("Length", 20, min: 1)
let e1 = ta.ema(close, len)
let e2 = ta.ema(e1, len)
let e3 = ta.ema(e2, len)
plot(3 * e1 - 3 * e2 + e3, "TEMA", color: #14b8a6)
`,
  ),
  s(
    'hma',
    'Hull Moving Average',
    'Trend',
    `
indicator "Hull MA" (overlay: true)
let len = input.int("Length", 21, min: 2)
let half = input.int("Half length", 10, min: 1)
let root = input.int("Sqrt length", 5, min: 1)
let raw = 2 * ta.wma(close, half) - ta.wma(close, len)
let hma = ta.wma(raw, root)
plot(hma, "HMA", color: hma > hma[1] ? #30a46c : #e5484d)
`,
  ),
  s(
    'vwma',
    'Volume-Weighted MA',
    'Trend',
    `
indicator "VWMA" (overlay: true)
let len = input.int("Length", 20, min: 1)
plot(ta.sma(close * volume, len) / ta.sma(volume, len), "VWMA", color: #f0b429)
`,
  ),
  s(
    'vwap',
    'VWAP (daily)',
    'Trend',
    `
indicator "VWAP" (overlay: true)
let day = math.floor(time / 86400)
var pv = 0
var vol = 0
if day != day[1] {
  pv := 0
  vol := 0
}
pv := pv + hlc3 * volume
vol := vol + volume
plot(vol > 0 ? pv / vol : na, "VWAP", color: #a855f7)
`,
  ),
  s(
    'supertrend',
    'Supertrend',
    'Trend',
    `
indicator "Supertrend" (overlay: true)
let len = input.int("ATR length", 10, min: 1)
let mult = input.float("Multiplier", 3, min: 0.1)
let atr = ta.atr(len)
let up = hl2 - mult * atr
let dn = hl2 + mult * atr
var lower = 0
var upper = 0
var trend = 1
lower := close[1] > lower[1] ? math.max(up, nz(lower[1], up)) : up
upper := close[1] < upper[1] ? math.min(dn, nz(upper[1], dn)) : dn
if trend == -1 and close > upper[1] {
  trend := 1
} else if trend == 1 and close < lower[1] {
  trend := -1
}
plot(trend == 1 ? lower : na, "Up", color: #30a46c)
plot(trend == -1 ? upper : na, "Down", color: #e5484d)
`,
  ),
  s(
    'donchian',
    'Donchian Channels',
    'Trend',
    `
indicator "Donchian" (overlay: true)
let len = input.int("Length", 20, min: 1)
let hi = ta.highest(high, len)
let lo = ta.lowest(low, len)
plot(hi, "Upper", color: #2f8cf0, width: 1)
plot((hi + lo) / 2, "Basis", color: #f0b429, width: 1)
plot(lo, "Lower", color: #2f8cf0, width: 1)
`,
  ),
  s(
    'ichimoku',
    'Ichimoku (lines)',
    'Trend',
    `
indicator "Ichimoku" (overlay: true)
let conv = input.int("Conversion", 9, min: 1)
let base = input.int("Base", 26, min: 1)
let spanB = input.int("Span B", 52, min: 1)
let tenkan = (ta.highest(high, conv) + ta.lowest(low, conv)) / 2
let kijun = (ta.highest(high, base) + ta.lowest(low, base)) / 2
plot(tenkan, "Conversion", color: #2f8cf0, width: 1)
plot(kijun, "Base", color: #e5484d, width: 1)
plot((tenkan + kijun) / 2, "Span A", color: #30a46c, width: 1)
plot((ta.highest(high, spanB) + ta.lowest(low, spanB)) / 2, "Span B", color: #f0b429, width: 1)
`,
  ),
  // ------------------------------------------------------------------ momentum
  s(
    'rsi',
    'RSI with bands',
    'Momentum',
    `
indicator "RSI"
let len = input.int("Length", 14, min: 1)
let r = ta.rsi(close, len)
plot(r, "RSI", color: r > 70 ? #e5484d : r < 30 ? #30a46c : #a855f7)
hline(70, "Overbought")
hline(30, "Oversold")
`,
  ),
  s(
    'macd',
    'MACD',
    'Momentum',
    `
indicator "MACD"
let fast = input.int("Fast", 12, min: 1)
let slow = input.int("Slow", 26, min: 1)
let sig = input.int("Signal", 9, min: 1)
let m = ta.ema(close, fast) - ta.ema(close, slow)
let s = ta.ema(m, sig)
let h = m - s
plot(h, "Histogram", style: "histogram", color: h >= 0 ? #30a46c80 : #e5484d80)
plot(m, "MACD", color: #2f8cf0)
plot(s, "Signal", color: #f0b429)
`,
  ),
  s(
    'stoch',
    'Stochastic',
    'Momentum',
    `
indicator "Stochastic"
let len = input.int("%K length", 14, min: 1)
let smooth = input.int("%K smoothing", 3, min: 1)
let dlen = input.int("%D smoothing", 3, min: 1)
let hh = ta.highest(high, len)
let ll = ta.lowest(low, len)
let fast = hh == ll ? 0 : 100 * (close - ll) / (hh - ll)
let k = ta.sma(fast, smooth)
plot(k, "%K", color: #2f8cf0)
plot(ta.sma(k, dlen), "%D", color: #f0b429)
hline(80)
hline(20)
`,
  ),
  s(
    'stochrsi',
    'Stochastic RSI',
    'Momentum',
    `
indicator "Stoch RSI"
let rlen = input.int("RSI length", 14, min: 1)
let slen = input.int("Stoch length", 14, min: 1)
let r = ta.rsi(close, rlen)
let hh = ta.highest(r, slen)
let ll = ta.lowest(r, slen)
let k = ta.sma(hh == ll ? 0 : 100 * (r - ll) / (hh - ll), 3)
plot(k, "K", color: #2f8cf0)
plot(ta.sma(k, 3), "D", color: #f0b429)
hline(80)
hline(20)
`,
  ),
  s(
    'williams-r',
    'Williams %R',
    'Momentum',
    `
indicator "Williams %R"
let len = input.int("Length", 14, min: 1)
let hh = ta.highest(high, len)
let ll = ta.lowest(low, len)
plot(hh == ll ? na : -100 * (hh - close) / (hh - ll), "%R", color: #a855f7)
hline(-20)
hline(-80)
`,
  ),
  s(
    'cci',
    'Commodity Channel Index',
    'Momentum',
    `
indicator "CCI"
let len = input.int("Length", 20, min: 1)
let tp = hlc3
let ma = ta.sma(tp, len)
// Mean deviation approximated with the standard deviation (×0.8 ≈ for normal data).
let dev = ta.stdev(tp, len) * 0.8
plot(dev == 0 ? na : (tp - ma) / (0.015 * dev), "CCI", color: #14b8a6)
hline(100)
hline(-100)
`,
  ),
  s(
    'momentum',
    'Momentum',
    'Momentum',
    `
indicator "Momentum"
let len = input.int("Length", 10, min: 1)
plot(ta.change(close, len), "Momentum", color: #2f8cf0)
hline(0)
`,
  ),
  s(
    'roc',
    'Rate of Change',
    'Momentum',
    `
indicator "ROC"
let len = input.int("Length", 9, min: 1)
plot(ta.roc(close, len), "ROC %", color: #f0b429)
hline(0)
`,
  ),
  s(
    'ao',
    'Awesome Oscillator',
    'Momentum',
    `
indicator "Awesome Oscillator"
let ao = ta.sma(hl2, 5) - ta.sma(hl2, 34)
plot(ao, "AO", style: "histogram", color: ao >= ao[1] ? #30a46c : #e5484d)
`,
  ),
  s(
    'elder-ray',
    'Elder Ray',
    'Momentum',
    `
indicator "Elder Ray"
let len = input.int("EMA length", 13, min: 1)
let ema = ta.ema(close, len)
plot(high - ema, "Bull power", style: "histogram", color: #30a46c80)
plot(low - ema, "Bear power", style: "histogram", color: #e5484d80)
`,
  ),
  // ------------------------------------------------------------------ volatility
  s(
    'bollinger',
    'Bollinger Bands',
    'Volatility',
    `
indicator "Bollinger Bands" (overlay: true)
let len = input.int("Length", 20, min: 1)
let mult = input.float("StdDev", 2, min: 0.1)
let basis = ta.sma(close, len)
let dev = mult * ta.stdev(close, len)
plot(basis, "Basis", color: #f0b429, width: 1)
plot(basis + dev, "Upper", color: #2f8cf0, width: 1)
plot(basis - dev, "Lower", color: #2f8cf0, width: 1)
`,
  ),
  s(
    'bb-percent',
    'Bollinger %B',
    'Volatility',
    `
indicator "Bollinger %B"
let len = input.int("Length", 20, min: 1)
let basis = ta.sma(close, len)
let dev = 2 * ta.stdev(close, len)
plot(dev == 0 ? na : (close - (basis - dev)) / (2 * dev), "%B", color: #2f8cf0)
hline(1)
hline(0)
`,
  ),
  s(
    'bb-width',
    'Bollinger Bandwidth',
    'Volatility',
    `
indicator "Bollinger Bandwidth"
let len = input.int("Length", 20, min: 1)
let basis = ta.sma(close, len)
let sd = ta.stdev(close, len)
plot(basis == 0 ? na : 400 * sd / basis, "Bandwidth %", color: #14b8a6)
`,
  ),
  s(
    'keltner',
    'Keltner Channels',
    'Volatility',
    `
indicator "Keltner Channels" (overlay: true)
let len = input.int("Length", 20, min: 1)
let mult = input.float("Multiplier", 2, min: 0.1)
let basis = ta.ema(close, len)
let range = ta.atr(len) * mult
plot(basis, "Basis", color: #f0b429, width: 1)
plot(basis + range, "Upper", color: #a855f7, width: 1)
plot(basis - range, "Lower", color: #a855f7, width: 1)
`,
  ),
  s(
    'atr',
    'Average True Range',
    'Volatility',
    `
indicator "ATR"
let len = input.int("Length", 14, min: 1)
plot(ta.atr(len), "ATR", color: #e5484d)
`,
  ),
  s(
    'chop',
    'Choppiness Index',
    'Volatility',
    `
indicator "Choppiness"
let len = input.int("Length", 14, min: 2)
let sumTr = ta.sma(ta.tr(), len) * len
let range = ta.highest(high, len) - ta.lowest(low, len)
plot(range <= 0 ? na : 100 * math.log(sumTr / range) / math.log(len), "CHOP", color: #14b8a6)
hline(61.8)
hline(38.2)
`,
  ),
  // ------------------------------------------------------------------ volume
  s(
    'obv',
    'On-Balance Volume',
    'Volume',
    `
indicator "OBV"
var obv = 0
if bar_index == 0 {
  obv := volume
} else if close > close[1] {
  obv := obv + volume
} else if close < close[1] {
  obv := obv - volume
}
plot(obv, "OBV", color: #2f8cf0)
`,
  ),
  s(
    'cmf',
    'Chaikin Money Flow',
    'Volume',
    `
indicator "Chaikin Money Flow"
let len = input.int("Length", 20, min: 1)
let mfm = high == low ? 0 : ((close - low) - (high - close)) / (high - low)
let volSum = ta.sma(volume, len)
let flowAvg = ta.sma(mfm * volume, len)
plot(volSum == 0 ? na : flowAvg / volSum, "CMF", style: "histogram", color: #14b8a680)
hline(0)
`,
  ),
  s(
    'mfi',
    'Money Flow Index',
    'Volume',
    `
indicator "MFI"
let len = input.int("Length", 14, min: 1)
let tp = hlc3
let flow = tp * volume
let pos = ta.sma(tp > tp[1] ? flow : 0, len)
let neg = ta.sma(tp < tp[1] ? flow : 0, len)
plot(neg == 0 ? 100 : 100 - 100 / (1 + pos / neg), "MFI", color: #a855f7)
hline(80)
hline(20)
`,
  ),
  // ------------------------------------------------------------------ strategies
  s(
    'ma-cross-strategy',
    'MA Cross strategy',
    'Strategy',
    `
strategy "MA Cross" (overlay: true, initial_capital: 10000, commission_percent: 0.1)
let fastLen = input.int("Fast", 20, min: 1)
let slowLen = input.int("Slow", 50, min: 1)
let fast = ta.sma(close, fastLen)
let slow = ta.sma(close, slowLen)
plot(fast, "Fast", color: #30a46c, width: 1)
plot(slow, "Slow", color: #e5484d, width: 1)
let up = ta.crossover(fast, slow)
let down = ta.crossunder(fast, slow)
if up {
  strategy.entry("Long", strategy.long)
}
if down {
  strategy.entry("Short", strategy.short)
}
`,
  ),
  s(
    'rsi-reversion-strategy',
    'RSI mean-reversion strategy',
    'Strategy',
    `
strategy "RSI Reversion" (initial_capital: 10000, commission_percent: 0.1)
let len = input.int("RSI length", 14, min: 1)
let lower = input.int("Buy below", 30, min: 1, max: 99)
let upper = input.int("Sell above", 70, min: 1, max: 99)
let r = ta.rsi(close, len)
plot(r, "RSI", color: #a855f7)
hline(70)
hline(30)
let buy = ta.crossover(r, lower)
let sell = ta.crossunder(r, upper)
if buy {
  strategy.entry("Long", strategy.long)
}
if sell {
  strategy.close("Long")
}
`,
  ),
  s(
    'supertrend-strategy',
    'Supertrend strategy',
    'Strategy',
    `
strategy "Supertrend" (overlay: true, initial_capital: 10000, commission_percent: 0.1)
let len = input.int("ATR length", 10, min: 1)
let mult = input.float("Multiplier", 3, min: 0.1)
let atr = ta.atr(len)
var lower = 0
var upper = 0
var trend = 1
lower := close[1] > lower[1] ? math.max(hl2 - mult * atr, nz(lower[1], hl2)) : hl2 - mult * atr
upper := close[1] < upper[1] ? math.min(hl2 + mult * atr, nz(upper[1], hl2)) : hl2 + mult * atr
let flipUp = trend == -1 and close > upper[1]
let flipDown = trend == 1 and close < lower[1]
if flipUp {
  trend := 1
  strategy.entry("Long", strategy.long)
} else if flipDown {
  trend := -1
  strategy.entry("Short", strategy.short)
}
plot(trend == 1 ? lower : upper, "Trail", color: trend == 1 ? #30a46c : #e5484d)
`,
  ),
];

export const NEW_SCRIPT = `indicator "My script" (overlay: false)

let len = input.int("Length", 14, min: 1)
let r = ta.rsi(close, len)

plot(r, "RSI", color: r > 70 ? #e5484d : r < 30 ? #30a46c : #2f8cf0)
hline(70)
hline(30)
`;
