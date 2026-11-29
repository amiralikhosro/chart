# Feature audit vs. the TradingView inventory (docs/PLAN.md §1)

Status: ✅ done · 🟡 partial · ❌ missing · 🔒 blocked on a paid data vendor / account.
Updated with every gap-closing batch. Last audit: 2026-11-29.

## Charting

| Area          | Status | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chart types   | 🟡     | Candles, hollow candles, Heikin Ashi, bars, columns, line, line with markers, step line, area, baseline, Renko, line break, Kagi, P&F, range bars. Missing: HLC area, high-low, volume candles, volume footprint, TPO, session volume profile                                                                                                                                                                                                                                                                                                                                                                                     |
| Timeframes    | 🟡     | 1m–1M (11). Missing: seconds/ticks, custom intervals, session templates (crypto is 24/7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Scales        | 🟡     | Auto, log, percent, indexed to 100, invert, percent while comparing. Missing: left scale, multiple scales, lock ratio, merge/unmerge panes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Layouts       | 🟡     | 1/2/3/4/6/8 charts, sync symbol/interval/crosshair/time, saved account layouts, PNG snapshot + link. Missing: 16 charts, drawing sync, chart/indicator templates                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Drawing tools | 🟡     | 47 tools in 9 groups with magnet, styles, lock, drag: lines (trend, ray, extended, arrow, angle, info, horizontal/vertical/cross), Andrews/Schiff/modified Schiff pitchforks, shapes (rectangle, ellipse, circle, triangle, channel, brush), Fib retracement/extension/channel/fan/time zones/circles, Gann box/fan, XABCD/ABCD/H&S/triangle/three drives, Elliott impulse/correction/triangle/combo, measure, long/short positions, text/callout/price label/arrows/flag; drawing list (select, hide, lock, delete, hide/lock/delete all). Missing: Fib arcs/spirals/wedges, Gann square, cycles, icons/emoji, drawing templates |
| Analysis      | 🟡     | Compare (3), visible-range volume profile, bar replay, alerts on chart. Missing: symbol math/spreads, data window, anchored VWAP, fixed-range/anchored profiles, seasonals                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Indicators    | 🟡     | 11 built-ins + 51 ChartScript library scripts + community scripts. Missing: pivots, ZigZag, auto-fib, candlestick patterns (need script drawings), indicator-on-indicator                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## Scripting & strategies

| Area            | Status | Notes                                                                                                                                                                                                      |
| --------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language        | 🟡     | ChartScript: series model, inputs, history, TA library, plots/hlines, colors, strategies, `alert()`. Missing: multi-timeframe/symbol requests, drawings (lines/boxes/labels/tables), libraries, user types |
| Editor          | ✅     | Highlighting, autocomplete, live diagnostics, save, publish to library. Missing: versions, protected/invite-only                                                                                           |
| Strategy tester | 🟡     | Metrics, trades, equity curve, commission. Missing: drawdown chart, slippage, properties panel, deep backtesting, script screener                                                                          |

## Markets & data

| Area                                                 | Status | Notes                                                    |
| ---------------------------------------------------- | ------ | -------------------------------------------------------- |
| Crypto CEX                                           | ✅     | Binance, LBank, Bybit, OKX (public APIs, live + history) |
| Crypto DEX                                           | ❌     | Candidate: GeckoTerminal public API                      |
| Stocks/ETFs/indices/futures/forex/bonds/options      | 🔒     | Need a licensed vendor (Polygon/Databento/Twelve Data…)  |
| Fundamentals, calendars, news, corporate actions     | 🔒     | Vendor-dependent                                         |
| Heatmaps, symbol pages, symbol search, exchange list | ✅     | Crypto heatmap per exchange; SSR symbol pages + sitemap  |

## Screeners, watchlists, alerts

| Area       | Status | Notes                                                                                                                                                                                                                       |
| ---------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Screener   | ✅     | Crypto pairs across exchanges; 24h/1W/1M/3M/YTD/1Y change, range, volume, relative volume; filters, presets, URL state; column picker; saved screens (per browser). Missing: server-synced screens, technical-rating fields |
| Watchlists | 🟡     | Up to 20 lists per layout (create, rename, delete, switch), import/export as text. Missing: sections, flags/colors, symbol details panel                                                                                    |
| Alerts     | 🟡     | Price, indicator, script `alert()`; once/every time; in-app + desktop notification + signed webhook; log; 24/7 server-side. Missing: drawing alerts, strategy fill alerts, email, push, SMS                                 |

## Trading

| Area                | Status | Notes                                                                                 |
| ------------------- | ------ | ------------------------------------------------------------------------------------- |
| Paper trading       | ✅     | Market/limit/stop, brackets/OCO, drag orders on chart, live P&L                       |
| Broker integrations | 🔒     | Need broker accounts/keys                                                             |
| Depth of Market     | ✅     | 50-level books from each venue (1 s), cumulative ladder, click a price → limit ticket |

## Social / platform

| Area                                  | Status | Notes                         |
| ------------------------------------- | ------ | ----------------------------- |
| Ideas, minds, profiles, follow, chats | ❌     | Community script library only |
| Desktop / mobile apps, widgets        | ❌     | Responsive web only           |
| Languages                             | ❌     | English only                  |
| Plans & billing                       | ❌     | —                             |
| AI copilot                            | ❌     | Needs an API key              |
| Keyboard shortcuts, themes            | ✅     |                               |
