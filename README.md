# Charting Platform

TradingView-class charting platform.

| Document                                                       | Contents                      |
| -------------------------------------------------------------- | ----------------------------- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)                 | How it works today            |
| [`docs/ROADMAP.md`](docs/ROADMAP.md)                           | What to do next, in order     |
| [`docs/PRODUCTION_READINESS.md`](docs/PRODUCTION_READINESS.md) | Checklist before going public |
| [`docs/FEATURES.md`](docs/FEATURES.md)                         | Feature inventory             |
| [`docs/PLAN.md`](docs/PLAN.md)                                 | Original master plan          |

## Prerequisites

Node 24+, pnpm 12, Docker, Rust stable (`rustup`) with `wasm32-unknown-unknown`, `wasm-pack`.

## Quick start

```bash
cp .env.example .env          # then set BETTER_AUTH_SECRET (openssl rand -base64 32)
pnpm install
pnpm infra:up                 # Postgres + TimescaleDB, Redis
pnpm --filter @repo/api db:migrate
pnpm --filter @repo/api seed:dev     # optional: dev account from DEV_USER_EMAIL / DEV_USER_PASSWORD in .env
pnpm wasm                     # build Rust indicator engine → packages/engine-wasm/pkg
pnpm ingest                   # Binance backfill + live stream → TimescaleDB/Redis (runs migrations)
pnpm gateway                  # realtime WebSocket gateway :4100
pnpm alerts                   # price-alert evaluator (Redis bars → Postgres events → SSE + webhooks)
pnpm broker                   # paper-trading broker (fills simulated orders on live prices)
pnpm dev                      # web :3000, api :4000
```

## Docker / Oracle Cloud

- Local full stack: `pnpm docker:up` (see `docker-compose.yml`).
- Public VM (production + Resend mail): copy `.env.production.example` → `.env`, set `PUBLIC_HOST` / `RESEND_API_KEY` / `BETTER_AUTH_SECRET`, then `bash scripts/oci-bootstrap.sh`. Guide: [`docs/deploy-oracle.md`](docs/deploy-oracle.md).

## Features

- Live charts of about 3,100 symbols from public sources (no keys): crypto spot and perpetuals on Binance, LBank, Bybit and OKX, spot on Coinbase and Kraken, and stocks, ETFs, forex, indices and commodities (some sources are delayed, see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)). 1-second to 12-month intervals, candles / bars / line / area / Heikin Ashi, plus time-independent Renko, line break, Kagi, Point & Figure and range bars (Rust/WASM, box size from ATR(14))
- Infinite history scroll (paging keeps the viewport), live updates, resync after reconnect
- Indicators computed in Rust→WASM: Volume, SMA, EMA, WMA, Bollinger Bands, VWAP, RSI, MACD, Stochastic, ATR, OBV
- About 50 drawing tools (lines, ray, arrow, horizontal/vertical/cross lines, rectangle, parallel channel, Fibonacci retracement, price/date ranges, long/short positions, text) with magnet, styles, lock; drawings follow the symbol across intervals
- Accounts (email + password, confirmed by an emailed code) with saved layouts: autosave, multiple layouts, conflict-safe across tabs/devices; the local workspace is imported on first sign-in
- Multi-chart layouts (1, 2 side-by-side/stacked, 4) with per-chart symbol/interval/type/indicators and optional sync of symbol, interval, crosshair and time
- Analysis: compare up to 3 symbols (percent scale), visible-range volume profile (Rust/WASM: value area + POC), bar replay (pick a bar, play/step/speed), Alt+key drawing shortcuts (T trend, H horizontal, J h-ray, V vertical, C cross, F fib, R rectangle, P channel, L/S positions)
- ChartScript: our own loop-free indicator/strategy language (docs/script-language.md) with an in-app editor (live diagnostics, autocomplete), 46 classic indicators + 5 strategies in the built-in library, save to your account, publish to the community library
- Strategy tester: entries/exits on the chart, metrics (net profit, win rate, profit factor, max drawdown, buy & hold), equity curve, trade list
- Server-side indicator and script alerts: pick an indicator condition (RSI level, MACD cross, price vs MA, MA crossover, Bollinger breakout) or any `alert(condition, "message")` line of your own ChartScript; evaluated by the alerts service on every bar close of the chosen interval, with the browser closed
- Server-side price alerts (cross / cross up / cross down / above / below; once or every time), live in-app toasts + desktop notifications, HMAC-signed webhooks with SSRF protection; alert levels drawn on the chart
- Indicator settings (edit parameters, multiple instances of the same indicator)
- Symbol search (type anywhere or ⌘K), live watchlist, OHLC legend, light/dark, persisted workspace
- Paper trading: a simulated 100,000 USDT account per user with market/limit/stop orders, take-profit/stop-loss brackets (OCO), reduce-only closes, longs and shorts at 1× margin, 0.1% fees; positions and working orders drawn on the chart (drag an order line to move it), live P&L, fills pushed in real time (`services/broker`)
- Market pages: live **screener** (`/screener`: sort/filter by price, 24h/1W/1M change, range, volume; presets; state in the URL), **heatmap** (`/heatmap`: squarified treemap sized by volume, colored by 24h/1W/1M change) and server-rendered **symbol pages** (`/symbols/BINANCE-BTCUSDT`: price, 1-year chart, performance, 52-week range, key stats) with a sitemap; `/?symbol=EXCHANGE:SYMBOL` opens a chart

## Layout

| Path                   | What                                                        |
| ---------------------- | ----------------------------------------------------------- |
| `apps/web`             | Next.js workspace UI                                        |
| `apps/api`             | Fastify API: auth (Better Auth), health, app data (Drizzle) |
| `packages/types`       | Shared zod schemas (Bar, SymbolInfo, Interval…)             |
| `packages/ui`          | Design tokens (Tailwind v4 `@theme`) + components           |
| `packages/chart-core`  | `ChartCore` interface + our own Canvas 2D chart engine      |
| `packages/engine-wasm` | wasm-pack output of `crates/engine-wasm`                    |
| `crates/engine-core`   | Streaming indicators (Rust), shared by browser and servers  |
| `crates/engine-wasm`   | WASM bindings                                               |
| `services/gateway`     | Rust WebSocket gateway                                      |
| `services/broker`      | Paper-trading broker (order triggering + fills)             |
| `infra/`               | docker-compose, Postgres/Timescale init SQL                 |

## Commands

|                                                             |                                               |
| ----------------------------------------------------------- | --------------------------------------------- |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` | all JS packages via Turborepo                 |
| `pnpm --filter @repo/web e2e`                               | Playwright smoke test                         |
| `pnpm rust:check`                                           | cargo fmt + clippy + test                     |
| `pnpm --filter @repo/api db:generate`                       | new Drizzle migration from `src/db/schema.ts` |

## Data flow

```
Binance REST ──backfill──────┐
Binance WS (1m + 1D klines) ─┼─> ingest ──> TimescaleDB (bars_1m, bars_1d) <── api /v1/bars (time_bucket)
Binance WS !miniTicker@arr ──┘     │   └──> market.symbol_stats <── api /v1/screener, /v1/symbols/:t/overview
                                   └─────> Redis pub/sub bars:{ticker}:{interval} ──> gateway ──WS──> web
```

Venues: `INGEST_VENUES=binance,lbank,bybit,okx,binance-perp,bybit-perp,okx-perp,lbank-perp,coinbase,kraken,yahoo,dukascopy` (default all; `services/ingest/src/venue.rs`). Coinbase and Kraken are USD spot. `yahoo` tracks listed stocks, ETFs, forex, indices and commodity futures (`COMEX:XAUUSD`, `NYMEX:OIL`). `dukascopy` tracks spot bid candles (`DUKASCOPY:XAUUSD`, `DUKASCOPY:XAGUSD`, `DUKASCOPY:OIL`, `DUKASCOPY:BRENT`). FXCM is not a venue: its public candle files omit XAUUSD and the REST API needs a Trading Station token. Per venue `INGEST_MAX_SYMBOLS_<VENUE>` / `INGEST_TOP_<VENUE>` override the universe size. LBank's daily bars follow its UTC+8 trading day (symbols carry `timezone = Asia/Shanghai`); venues without a closed-bar flag get closes inferred when the next bar starts.

Universe: on start, ingest ranks every trading USDT spot pair (stablecoin and leveraged-token bases excluded) by 24h quote volume and tracks the top `INGEST_MAX_SYMBOLS` (300); the top `INGEST_TOP` (50) get `BACKFILL_1M_DAYS` (30) of 1m history, the rest `BACKFILL_1M_DAYS_STANDARD` (7); all get `BACKFILL_1D_DAYS` (~7 years, from ~2020) of daily bars (1W/1M derive from 1D). `BACKFILL_DEEP_BASES` (default `BTC,AAVE,XLM,GOLD,UGOLD`) always get top-tier 1m depth on spot and perp. `INGEST_SYMBOLS=BTCUSDT,…` pins an explicit list instead (Binance spot); `INGEST_SYMBOLS_<VENUE>` does it for any venue (`INGEST_SYMBOLS_LBANK_PERP=BTCUSDT,GOLDUSDT`).

Only 1m and 1D are streamed (2 streams per symbol, 100 symbols per connection); ingest derives 3m–4h from 1m and 1W/1M from 1D itself (`services/ingest/src/aggregate.rs`, seeded from the database after each gap backfill) and publishes every interval. First start backfills for roughly 10–20 minutes; restarts resume from `market.backfill_state`. If `HTTPS_PROXY` is set, ingest tunnels the WebSockets through it.

## Ports

web 3000 · api 4000 · gateway 4100 · postgres 5432 · redis 6379

## Third-party notices

Charts are rendered by our own engine (`packages/chart-core/src/engine`, Canvas 2D); no third-party charting library is used.
