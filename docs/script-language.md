# ChartScript reference

ChartScript is the platform's own language for indicators and strategies. It runs once per
bar, from the oldest bar to the newest, in a WASM sandbox in the browser (and later on
servers for alerts and screeners). **There are no loops**: every script finishes in time
proportional to the number of bars, so no published script can hang the page.

```text
indicator "RSI bands" (overlay: false)

let len = input.int("Length", 14, min: 1, max: 200)
let r = ta.rsi(close, len)

plot(r, "RSI", color: r > 70 ? #e5484d : r < 30 ? #30a46c : #2f8cf0)
hline(70, "Overbought")
hline(30, "Oversold")
```

## Header

`indicator "Name" (overlay: true|false)` — overlay draws on the price pane; otherwise the
script gets its own pane.

`strategy "Name" (initial_capital: 10000, qty_percent: 100, commission_percent: 0.1)` —
enables `strategy.*` orders and the strategy tester.

## Statements

| Statement                                  | Meaning                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------ |
| `let x = expr`                             | A value computed on every bar. `x[1]` is its value one bar ago.          |
| `let n = 14` / `let n = input.int(…)`      | A constant (usable as a `length`).                                       |
| `var x = expr`                             | Initialized once, on the first bar; keeps its value between bars.        |
| `x := expr`                                | Update a `var`.                                                          |
| `if cond { … } else if … { … } else { … }` | Conditional statements. A `let` inside a branch that didn't run is `na`. |
| `plot(…)`, `hline(…)`                      | Output (top level only).                                                 |
| `strategy.entry/close/close_all(…)`        | Orders (strategies).                                                     |

Statements end at the end of a line or `;`. A line ending in an operator, `,` or an open
`(`/`[` continues on the next line. Comments start with `//`.

## Values and types

Numbers (`na` = not available; any arithmetic with `na` gives `na`), booleans
(`true/false`, `and or not`), colors (`#rrggbb`, `#rrggbbaa`, `color.rgb(r, g, b, alpha)`,
`color.red …`) and text (titles and ids only). `cond ? a : b` picks a value.

History: `name[n]` on any `let`/`var` name or built-in series (`close[1]`). The offset is
a whole number ≥ 0 — there is no access to future bars.

## Built-in series

`open high low close volume time bar_index last_bar_index hl2 hlc3 ohlc4` (`last_bar_index` is
the newest bar's `bar_index`: `if bar_index == last_bar_index { … }` runs once).

## Functions

- **Inputs:** `input.int(title, default, min:, max:, step:)`, `input.float(…)`,
  `input.bool(title, default)` — shown in the indicator settings.
- **Output:** `plot(series, title, color:, width: 1–4, style: "line" | "histogram" | "area")`,
  `hline(price, title, color:)`.
- **na:** `is_na(x)`, `nz(x, replacement = 0)`. Comparing with `na` is never true: `x == na`
  gives a warning, use `is_na(x)`.
- **Math:** `math.abs max min sqrt log exp pow round floor ceil sign` (`na` if any argument is).
- **TA** (stateful per call; `length` must be fixed): `ta.sma ema wma rma rsi stdev highest
lowest change roc atr tr cum crossover crossunder cross pivothigh pivotlow highestbars
lowestbars`. `ta.pivothigh(src, left, right)` returns the pivot confirmed on this bar (the
  value `right` bars ago) or na — draw it at `bar_index - right`; `ta.highestbars(src, len)`
  is how many bars ago the window's high was. Results match the platform's
  built-in indicators exactly (tested against the engine's golden fixtures). A `ta.*` call
  inside an `if` branch or `? :` only updates on bars where it runs — the editor warns. Both
  sides of `and` and `or` always run.
- **Strategy:** `strategy.entry(id, strategy.long | strategy.short)`, `strategy.close(id)`,
  `strategy.close_all()`.

## Drawings

`line(x1, y1, x2, y2, color:, width: 1–4, style: "solid" | "dashed" | "dotted", extend:
"none" | "right" | "both")`, `label(x, y, "text", color:, position: "above" | "below" |
"center")` and `box(x1, top, x2, bottom, color:)` draw on the script's pane. `x` is a
`bar_index` (fractional, or past the last bar to project into the future); `{}` in a label
shows the price. Each statement adds one object every time it runs; the newest 500 lines,
labels and boxes are kept, and an object with an na coordinate is skipped. There are no
handles to move or delete objects: draw history as it is confirmed (pivots) and the
current state once, on the last bar.

```
indicator "Swing labels" (overlay: true)
let ph = ta.pivothigh(high, 5, 5)
if not is_na(ph) {
  label(bar_index - 5, ph, "H {}", color: #e5484d)
}
```

The library's Patterns scripts (pivots, ZigZag, auto Fibonacci, candlestick patterns,
support & resistance) are built this way.

## Alerts

`alert(condition, "message")` declares an alert condition (up to 16 per script; the
message is a text literal). It draws nothing. From the script editor, **Alert…** creates a
server-side alert on one of these conditions for the chart's symbol and a chosen interval:
the alerts service runs the script whenever a bar of that interval closes and fires when
the condition is true on that bar (once, or at most once per bar).

```
indicator "RSI alerts"
let r = ta.rsi(close, 14)
plot(r)
alert(ta.crossover(r, 70), "RSI entered overbought")
alert(ta.crossunder(r, 30), "RSI entered oversold")
```

## Limits

Scripts from other people run in your browser and on the alerts service, so each has a fixed
budget. Going over one is a compile error, except where noted.

| What                                      | Limit                      |
| ----------------------------------------- | -------------------------- |
| Source                                    | 64 KB                      |
| Nested blocks or brackets                 | 48                         |
| Depth of one expression                   | 200 (`a + b + c…` counts)  |
| `ta.*` calls                              | 128                        |
| Window length                             | 5,000 bars (longer is cut) |
| `plot` statements / variables             | 64 / 500                   |
| `line`, `label`, `box` statements         | 64                         |
| `strategy.*` order statements / id length | 64 / 64 characters         |
| `alert` conditions                        | 16                         |

A calculation without a finite result (a division by zero, the logarithm of 0) is `na`.

## Strategy semantics

Orders placed on a bar fill at the **next bar's open**. One net position: an entry in the
other direction closes and reverses; an entry in the same direction is ignored. Position
size = `qty_percent` of equity at the fill; commission is charged on both sides. Equity is
marked to each bar's close. A short whose loss has used up the whole equity is closed. An open position at the end is reported with unrealized P&L.
