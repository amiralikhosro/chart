# Charting Platform

TradingView-class charting platform. Plan: [`docs/PLAN.md`](docs/PLAN.md).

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
pnpm dev                      # web :3000, api :4000
```

## Features (Phase 1)

- Live crypto charts (8 Binance pairs): 1m–1M intervals, candles / bars / line / area / Heikin Ashi
- Infinite history scroll (paging keeps the viewport), live updates, resync after reconnect
- Indicators computed in Rust→WASM: Volume, SMA, EMA, WMA, Bollinger Bands, VWAP, RSI, MACD, Stochastic, ATR, OBV
- 17 drawing tools (lines, ray, arrow, horizontal/vertical/cross lines, rectangle, parallel channel, Fibonacci retracement, price/date ranges, long/short positions, text) with magnet, styles, lock; drawings follow the symbol across intervals
- Accounts (email + password) with saved layouts: autosave, multiple layouts, conflict-safe across tabs/devices; the local workspace is imported on first sign-in
- Multi-chart layouts (1, 2 side-by-side/stacked, 4) with per-chart symbol/interval/type/indicators and optional sync of symbol, interval, crosshair and time
- Analysis: compare up to 3 symbols (percent scale), visible-range volume profile (Rust/WASM: value area + POC), bar replay (pick a bar, play/step/speed), Alt+key drawing shortcuts (T trend, H horizontal, J h-ray, V vertical, C cross, F fib, R rectangle, P channel, L/S positions)
- ChartScript: our own loop-free indicator/strategy language (docs/script-language.md) with an in-app editor (live diagnostics, autocomplete), 28 classic indicators + 3 strategies in the built-in library, save to your account, publish to the community library
- Strategy tester: entries/exits on the chart, metrics (net profit, win rate, profit factor, max drawdown, buy & hold), equity curve, trade list
- Server-side price alerts (cross / cross up / cross down / above / below; once or every time), live in-app toasts + desktop notifications, HMAC-signed webhooks with SSRF protection; alert levels drawn on the chart
- Indicator settings (edit parameters, multiple instances of the same indicator)
- Symbol search (type anywhere or ⌘K), live watchlist, OHLC legend, light/dark, persisted workspace

## Layout

| Path                   | What                                                        |
| ---------------------- | ----------------------------------------------------------- |
| `apps/web`             | Next.js workspace UI                                        |
| `apps/api`             | Fastify API: auth (Better Auth), health, app data (Drizzle) |
| `packages/types`       | Shared zod schemas (Bar, SymbolInfo, Interval…)             |
| `packages/ui`          | Design tokens (Tailwind v4 `@theme`) + components           |
| `packages/chart-core`  | `ChartCore` renderer interface + Lightweight Charts adapter |
| `packages/engine-wasm` | wasm-pack output of `crates/engine-wasm`                    |
| `crates/engine-core`   | Streaming indicators (Rust), shared by browser and servers  |
| `crates/engine-wasm`   | WASM bindings                                               |
| `services/gateway`     | Rust WebSocket gateway                                      |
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
Binance REST ──backfill──┐
Binance WS (11 intervals)─┴─> ingest ──> TimescaleDB (bars_1m, bars_1d) <── api /v1/bars (time_bucket)
                                 └─────> Redis pub/sub bars:{ticker}:{interval} ──> gateway ──WS──> web
```

1m/1d are stored; other intervals are bucketed at query time. Initial backfill: 90 days of 1m and ~4 years of 1d (≈5 minutes for 8 symbols). If `HTTPS_PROXY` is set, ingest tunnels the WebSocket through it.

## Ports

web 3000 · api 4000 · gateway 4100 · postgres 5432 · redis 6379

## Third-party notices

Charts are rendered with [Lightweight Charts™](https://github.com/tradingview/lightweight-charts) (Apache-2.0, © TradingView, Inc.). Its attribution logo stays enabled to satisfy the license notice.
