/**
 * Classic indicators and example strategies written in ChartScript. They double as the
 * language's examples and its regression suite (every one must compile and produce values:
 * see script-library.test.ts).
 */
export interface LibraryScript {
  id: string;
  name: string;
  category: 'Trend' | 'Momentum' | 'Volatility' | 'Volume' | 'Patterns' | 'Strategy';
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
  // ------------------------------------------------------------------ patterns (drawings)
  s(
    'pivots',
    'Pivot Points High/Low',
    'Patterns',
    `
indicator "Pivots HL" (overlay: true)
let left = input.int("Left bars", 10, min: 1)
let right = input.int("Right bars", 10, min: 1)
let ph = ta.pivothigh(high, left, right)
let pl = ta.pivotlow(low, left, right)
if not is_na(ph) {
  label(bar_index - right, ph, "{}", color: #e5484d)
}
if not is_na(pl) {
  label(bar_index - right, pl, "{}", color: #30a46c, position: "below")
}
alert(not is_na(ph), "New pivot high")
alert(not is_na(pl), "New pivot low")
`,
  ),
  s(
    'zigzag',
    'ZigZag',
    'Patterns',
    `
indicator "ZigZag" (overlay: true)
let depth = input.int("Depth", 8, min: 2)
let ph = ta.pivothigh(high, depth, depth)
let pl = ta.pivotlow(low, depth, depth)
// p: the newest swing (it may still be extended); q: the swing before it (locked).
var dir = 0
var px = na
var py = na
var qx = na
var qy = na
if not is_na(ph) {
  if dir == 1 {
    if ph > py {
      px := bar_index - depth
      py := ph
    }
  } else {
    if not is_na(qx) {
      line(qx, qy, px, py, color: #f0b429, width: 2)
    }
    qx := px
    qy := py
    px := bar_index - depth
    py := ph
    dir := 1
  }
}
if not is_na(pl) {
  if dir == -1 {
    if pl < py {
      px := bar_index - depth
      py := pl
    }
  } else {
    if not is_na(qx) {
      line(qx, qy, px, py, color: #f0b429, width: 2)
    }
    qx := px
    qy := py
    px := bar_index - depth
    py := pl
    dir := -1
  }
}
if bar_index == last_bar_index and not is_na(qx) {
  line(qx, qy, px, py, color: #f0b429, width: 2, style: "dashed")
}
`,
  ),
  s(
    'auto-fib',
    'Auto Fib Retracement',
    'Patterns',
    `
indicator "Auto Fib" (overlay: true)
let len = input.int("Lookback", 150, min: 10)
let hi = ta.highest(high, len)
let lo = ta.lowest(low, len)
let hb = ta.highestbars(high, len)
let lb = ta.lowestbars(low, len)
// Retrace the latest swing: from the older extreme to the newer one.
let up = hb < lb
let start = bar_index - math.max(hb, lb)
let range = hi - lo
let base = up ? hi : lo
let sgn = up ? -1 : 1
if bar_index == last_bar_index {
  line(start, base, bar_index, base, color: #94a3b8, extend: "right")
  line(start, base + sgn * range * 0.236, bar_index, base + sgn * range * 0.236, color: #e5484d, extend: "right")
  line(start, base + sgn * range * 0.382, bar_index, base + sgn * range * 0.382, color: #f0b429, extend: "right")
  line(start, base + sgn * range * 0.5, bar_index, base + sgn * range * 0.5, color: #30a46c, extend: "right")
  line(start, base + sgn * range * 0.618, bar_index, base + sgn * range * 0.618, color: #14b8a6, extend: "right")
  line(start, base + sgn * range * 0.786, bar_index, base + sgn * range * 0.786, color: #2f8cf0, extend: "right")
  line(start, base + sgn * range, bar_index, base + sgn * range, color: #94a3b8, extend: "right")
  label(start, base, "0 ({})", color: #94a3b8, position: "center")
  label(start, base + sgn * range * 0.236, "0.236 ({})", color: #e5484d, position: "center")
  label(start, base + sgn * range * 0.382, "0.382 ({})", color: #f0b429, position: "center")
  label(start, base + sgn * range * 0.5, "0.5 ({})", color: #30a46c, position: "center")
  label(start, base + sgn * range * 0.618, "0.618 ({})", color: #14b8a6, position: "center")
  label(start, base + sgn * range * 0.786, "0.786 ({})", color: #2f8cf0, position: "center")
  label(start, base + sgn * range, "1 ({})", color: #94a3b8, position: "center")
}
`,
  ),
  s(
    'candle-patterns',
    'Candlestick Patterns',
    'Patterns',
    `
indicator "Candles" (overlay: true)
let body = math.abs(close - open)
let range = high - low
let upper = high - math.max(open, close)
let lower = math.min(open, close) - low
let trend = ta.sma(close, 10)
let bullEngulf = close > open and close[1] < open[1] and close >= open[1] and open <= close[1] and body > body[1]
let bearEngulf = close < open and close[1] > open[1] and open >= close[1] and close <= open[1] and body > body[1]
let doji = range > 0 and body <= range * 0.1
let hammer = body > 0 and lower >= body * 2 and upper <= body * 0.5 and close < trend
let star = body > 0 and upper >= body * 2 and lower <= body * 0.5 and close > trend
if bullEngulf {
  label(bar_index, low, "Engulfing", color: #30a46c, position: "below")
}
if bearEngulf {
  label(bar_index, high, "Engulfing", color: #e5484d)
}
if hammer {
  label(bar_index, low, "Hammer", color: #30a46c, position: "below")
}
if star {
  label(bar_index, high, "Shooting star", color: #e5484d)
}
if doji and not hammer and not star {
  label(bar_index, high, "Doji", color: #94a3b8)
}
alert(bullEngulf, "Bullish engulfing")
alert(bearEngulf, "Bearish engulfing")
alert(hammer, "Hammer")
alert(star, "Shooting star")
`,
  ),
  s(
    'support-resistance',
    'Support & Resistance',
    'Patterns',
    `
indicator "S/R" (overlay: true)
let n = input.int("Pivot strength", 10, min: 2)
let ph = ta.pivothigh(high, n, n)
let pl = ta.pivotlow(low, n, n)
// The three latest pivot highs (resistance) and lows (support).
var r1 = na
var r1x = na
var r2 = na
var r2x = na
var r3 = na
var r3x = na
var s1 = na
var s1x = na
var s2 = na
var s2x = na
var s3 = na
var s3x = na
if not is_na(ph) {
  r3 := r2
  r3x := r2x
  r2 := r1
  r2x := r1x
  r1 := ph
  r1x := bar_index - n
}
if not is_na(pl) {
  s3 := s2
  s3x := s2x
  s2 := s1
  s2x := s1x
  s1 := pl
  s1x := bar_index - n
}
if bar_index == last_bar_index {
  line(r1x, r1, bar_index, r1, color: #e5484d, width: 2, extend: "right")
  line(r2x, r2, bar_index, r2, color: #e5484d, extend: "right")
  line(r3x, r3, bar_index, r3, color: #e5484d, style: "dashed", extend: "right")
  line(s1x, s1, bar_index, s1, color: #30a46c, width: 2, extend: "right")
  line(s2x, s2, bar_index, s2, color: #30a46c, extend: "right")
  line(s3x, s3, bar_index, s3, color: #30a46c, style: "dashed", extend: "right")
  label(bar_index + 4, r1, "R1 {}", color: #e5484d, position: "center")
  label(bar_index + 4, s1, "S1 {}", color: #30a46c, position: "center")
}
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

  // ------------------------------------------------------------------ more classics
  s(
    'wma',
    'Moving Average (weighted)',
    'Trend',
    `
indicator "WMA" (overlay: true)
let len = input.int("Length", 20, min: 1)
plot(ta.wma(close, len), "WMA", color: #f0b429)
`,
  ),
  s(
    'smma',
    'Smoothed Moving Average',
    'Trend',
    `
indicator "SMMA" (overlay: true)
let len = input.int("Length", 20, min: 1)
plot(ta.rma(close, len), "SMMA", color: #14b8a6)
`,
  ),
  s(
    'zlema',
    'Zero-Lag EMA',
    'Trend',
    `
indicator "ZLEMA" (overlay: true)
let len = input.int("Length", 20, min: 2)
// De-lag the input by its own momentum over half the period.
let lag = math.floor((len - 1) / 2)
plot(ta.ema(close + (close - close[lag]), len), "ZLEMA", color: #a855f7)
`,
  ),
  s(
    'linreg',
    'Linear Regression',
    'Trend',
    `
indicator "Linear Regression" (overlay: true)
let len = input.int("Length", 50, min: 2)
// Least squares over a rolling window, from moving averages of x, y, xy and x².
let x = bar_index
let mx = ta.sma(x, len)
let my = ta.sma(close, len)
let slope = (ta.sma(x * close, len) - mx * my) / (ta.sma(x * x, len) - mx * mx)
plot(my + slope * (x - mx), "LinReg", color: #2f8cf0, width: 2)
`,
  ),
  s(
    'adx',
    'Directional Movement (ADX, DI+/DI−)',
    'Trend',
    `
indicator "ADX"
let len = input.int("Length", 14, min: 1)
let up = high - high[1]
let down = low[1] - low
let plusDM = up > down and up > 0 ? up : 0
let minusDM = down > up and down > 0 ? down : 0
let tr = ta.rma(ta.tr(), len)
let plus = 100 * ta.rma(plusDM, len) / tr
let minus = 100 * ta.rma(minusDM, len) / tr
let dx = 100 * math.abs(plus - minus) / math.max(plus + minus, 0.000001)
plot(ta.rma(dx, len), "ADX", color: #f0b429, width: 2)
plot(plus, "DI+", color: #30a46c)
plot(minus, "DI−", color: #e5484d)
hline(25)
`,
  ),
  s(
    'trix',
    'TRIX',
    'Momentum',
    `
indicator "TRIX"
let len = input.int("Length", 15, min: 1)
let e3 = ta.ema(ta.ema(ta.ema(math.log(close), len), len), len)
plot(10000 * ta.change(e3), "TRIX", color: #e5484d)
hline(0)
`,
  ),
  s(
    'ppo',
    'Percentage Price Oscillator',
    'Momentum',
    `
indicator "PPO"
let fast = input.int("Fast", 12, min: 1)
let slow = input.int("Slow", 26, min: 1)
let sig = input.int("Signal", 9, min: 1)
let ppo = (ta.ema(close, fast) - ta.ema(close, slow)) / ta.ema(close, slow) * 100
let signal = ta.ema(ppo, sig)
plot(ppo - signal, "Histogram", color: ppo >= signal ? #30a46c : #e5484d, style: "histogram")
plot(ppo, "PPO", color: #2f8cf0)
plot(signal, "Signal", color: #f0b429)
`,
  ),
  s(
    'tsi',
    'True Strength Index',
    'Momentum',
    `
indicator "TSI"
let long = input.int("Long", 25, min: 1)
let short = input.int("Short", 13, min: 1)
let m = ta.change(close)
let tsi = 100 * ta.ema(ta.ema(m, long), short) / ta.ema(ta.ema(math.abs(m), long), short)
plot(tsi, "TSI", color: #2f8cf0)
plot(ta.ema(tsi, 13), "Signal", color: #e5484d)
hline(0)
`,
  ),
  s(
    'uo',
    'Ultimate Oscillator',
    'Momentum',
    `
indicator "Ultimate Oscillator"
let bp = close - math.min(low, close[1])
let tr = math.max(high, close[1]) - math.min(low, close[1])
let a7 = ta.sma(bp, 7) / ta.sma(tr, 7)
let a14 = ta.sma(bp, 14) / ta.sma(tr, 14)
let a28 = ta.sma(bp, 28) / ta.sma(tr, 28)
plot(100 * (4 * a7 + 2 * a14 + a28) / 7, "UO", color: #a855f7)
hline(70)
hline(30)
`,
  ),
  s(
    'cmo',
    'Chande Momentum Oscillator',
    'Momentum',
    `
indicator "CMO"
let len = input.int("Length", 9, min: 1)
let m = ta.change(close)
let up = ta.sma(m > 0 ? m : 0, len)
let down = ta.sma(m < 0 ? -m : 0, len)
plot(100 * (up - down) / math.max(up + down, 0.000001), "CMO", color: #14b8a6)
hline(50)
hline(-50)
`,
  ),
  s(
    'dpo',
    'Detrended Price Oscillator',
    'Momentum',
    `
indicator "DPO"
let len = input.int("Length", 21, min: 2)
// Price vs the moving average shifted back half a period: cycles without the trend.
plot(close[math.floor(len / 2) + 1] - ta.sma(close, len), "DPO", color: #f0b429)
hline(0)
`,
  ),
  s(
    'coppock',
    'Coppock Curve',
    'Momentum',
    `
indicator "Coppock Curve"
plot(ta.wma(ta.roc(close, 14) + ta.roc(close, 11), 10), "Coppock", color: #2f8cf0, style: "area")
hline(0)
`,
  ),
  s(
    'hv',
    'Historical Volatility',
    'Volatility',
    `
indicator "Historical Volatility"
let len = input.int("Length", 20, min: 2)
let periods = input.int("Bars per year", 365, min: 1)
plot(100 * ta.stdev(math.log(close / close[1]), len) * math.sqrt(periods), "HV %", color: #e5484d)
`,
  ),
  s(
    'envelope',
    'Moving Average Envelope',
    'Volatility',
    `
indicator "Envelope" (overlay: true)
let len = input.int("Length", 20, min: 1)
let pct = input.float("Percent", 2.5, min: 0)
let basis = ta.sma(close, len)
plot(basis, "Basis", color: #94a3b8)
plot(basis * (1 + pct / 100), "Upper", color: #2f8cf0)
plot(basis * (1 - pct / 100), "Lower", color: #2f8cf0)
`,
  ),
  s(
    'ad-line',
    'Accumulation/Distribution',
    'Volume',
    `
indicator "Accumulation/Distribution"
let range = high - low
let mfm = range == 0 ? 0 : ((close - low) - (high - close)) / range
plot(ta.cum(mfm * volume), "A/D", color: #14b8a6)
`,
  ),
  s(
    'force-index',
    'Force Index',
    'Volume',
    `
indicator "Force Index"
let len = input.int("Length", 13, min: 1)
let f = ta.ema(ta.change(close) * volume, len)
plot(f, "Force", color: f >= 0 ? #30a46c : #e5484d, style: "histogram")
hline(0)
`,
  ),
  s(
    'pvt',
    'Price Volume Trend',
    'Volume',
    `
indicator "PVT"
plot(ta.cum(nz(ta.change(close) / close[1]) * volume), "PVT", color: #a855f7)
`,
  ),
  s(
    'macd-strategy',
    'MACD crossover strategy',
    'Strategy',
    `
strategy "MACD Cross" (initial_capital: 10000, commission_percent: 0.1)
let fast = input.int("Fast", 12, min: 1)
let slow = input.int("Slow", 26, min: 1)
let sig = input.int("Signal", 9, min: 1)
let macd = ta.ema(close, fast) - ta.ema(close, slow)
let signal = ta.ema(macd, sig)
plot(macd, "MACD", color: #2f8cf0)
plot(signal, "Signal", color: #f0b429)
if ta.crossover(macd, signal) {
  strategy.entry("Long", strategy.long)
}
if ta.crossunder(macd, signal) {
  strategy.entry("Short", strategy.short)
}
`,
  ),
  s(
    'donchian-breakout-strategy',
    'Donchian breakout strategy',
    'Strategy',
    `
strategy "Donchian Breakout" (initial_capital: 10000, commission_percent: 0.1)
let entryLen = input.int("Entry channel", 20, min: 2)
let exitLen = input.int("Exit channel", 10, min: 2)
// Classic breakout: enter on a new N-bar high/low, exit on the shorter opposite channel.
let hiNow = ta.highest(high, entryLen)
let loNow = ta.lowest(low, entryLen)
let exitHiNow = ta.highest(high, exitLen)
let exitLoNow = ta.lowest(low, exitLen)
// Channels of the previous bar: today's bar must break them.
let hi = hiNow[1]
let lo = loNow[1]
let exitHi = exitHiNow[1]
let exitLo = exitLoNow[1]
var pos = 0
plot(hi, "Upper", color: #30a46c)
plot(lo, "Lower", color: #e5484d)
if close > hi {
  pos := 1
  strategy.entry("Long", strategy.long)
} else if close < lo {
  pos := -1
  strategy.entry("Short", strategy.short)
} else if pos == 1 and close < exitLo {
  pos := 0
  strategy.close("Long")
} else if pos == -1 and close > exitHi {
  pos := 0
  strategy.close("Short")
}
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
