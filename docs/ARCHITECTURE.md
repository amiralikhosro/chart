# Architecture

How the code works today (2026-12-17). Plans are in [PLAN.md](PLAN.md), the work left in [ROADMAP.md](ROADMAP.md). Detailed rules for contributors are in `CLAUDE.md`.

## Overview

```
 venues (REST, WebSocket)
        │
     ingest ──────► TimescaleDB (market.*) ◄──────── api ◄── HTTP ─┐
        │                    ▲      ▲                 ▲            │
        │ PUBLISH            │      │ SSE events ◄────┤            │
        ▼                    │      │                 │            │
      Redis ──► gateway ─────┼──────┼──── WebSocket ──┼──────► browser
        │                    │      │                 │   (Next.js, own chart
        ├──► alerts ─────────┘      │                 │    engine, WASM)
        └──► broker ────────────────┘                 │
              └── alerts:user:*, paper:user:* ──► Redis
```

| Part                      | Job                                                      | State                    | Instances                       |
| ------------------------- | -------------------------------------------------------- | ------------------------ | ------------------------------- |
| `services/ingest` (Rust)  | Follows all venues, fills history, builds every interval | Open bars in memory      | One                             |
| `services/gateway` (Rust) | Sends live bars to browsers                              | None                     | Any number                      |
| `services/alerts` (Rust)  | Evaluates alerts; sends webhooks and pushes              | Active alerts in memory  | One                             |
| `services/broker` (Rust)  | Fills paper orders                                       | Open orders in memory    | One                             |
| `apps/api` (Fastify)      | Accounts, history, screener, alerts, paper orders        | Rate limits in memory    | One today                       |
| `apps/web` (Next.js)      | The interface                                            | Workspace in the browser | Any number                      |
| `crates/engine-core`      | Indicators, bricks, sessions, volume profile             | —                        | Compiled into WASM and services |
| `crates/lang`             | ChartScript compiler and VM                              | —                        | The same                        |
| `packages/chart-core`     | Canvas 2D chart engine and drawings                      | —                        | Browser                         |

## Data flows

### Live prices

1. Ingest receives klines, trades or quotes. Trades move the open bar; the venue's own closed bar replaces it.
2. Ingest derives every other interval and publishes to `bars:{ticker}:{interval}`.
3. The gateway subscribes to exactly the channels its clients watch.
4. The browser replaces the bar with the same time. It never adds up bars itself.

Waiting for Redis or Postgres never holds up the sockets for long: during an outage messages are dropped, and bars wait in memory. A larger interval resumes after a reconnect as soon as its own symbol's history is complete, and every bar is closed by the venue, by the next bar, or by the clock.

Redis delivery can lose messages. Three things repair that: the gateway sends `resync` after it lost Redis, the browser checks for missing bars, and it loads history again after a reconnect.

### History

`GET /v1/bars` reads 1-minute or daily bars and groups them with `time_bucket`. The answer always includes the running bar's stored state. Quiet minutes are filled flat for markets that never close, up to one day. Longer holes, and markets with closing hours, are left empty.

### What is written to the database, and when

| Bar                           | Written                 | Wins against                |
| ----------------------------- | ----------------------- | --------------------------- |
| Finished (`Version::Settled`) | At once, or on re-fetch | Everything                  |
| Running (`Version::Open`)     | Every 5 s               | Only an older running state |

Rows that would not change are skipped. Ingest does not wait for fsync (`synchronous_commit=off`): a database crash can lose under a second of bars, and backfill fetches them again. This applies to ingest only, not to accounts or orders.

### Alerts

Price and drawing alerts run on each live 1-minute update. Script alerts run when a bar closes, over stored history plus that bar. A fire is one guarded `UPDATE`, so it happens once. After an outage of up to 24 hours, or when the stream skipped minutes, price crossings are looked up in the stored bars. The last update of each watched symbol is kept in Redis (`alerts:memory`). A script that cannot run is paused with the reason.

### Paper orders

The API writes the order and notifies the broker through Postgres (`paper_changed`). The broker fills it at the first fresh live price. One transaction covers the order, position, cash and trade.

## Storage

### PostgreSQL with TimescaleDB

| Schema     | Owner                                             | Contents                                                                                     |
| ---------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `market.*` | SQL in `infra/postgres/migrations`, run by ingest | `bars_1m`, `bars_1d`, `bars_1s`, `symbols`, `symbol_stats`, `backfill_state`, `archive_days` |
| `public.*` | Drizzle, `apps/api/src/db/schema.ts`              | Accounts, settings, layouts, scripts, alerts, paper trading                                  |

| Table     | Chunk    | Compressed after | Kept    |
| --------- | -------- | ---------------- | ------- |
| `bars_1m` | 7 days   | 7 days           | Forever |
| `bars_1d` | 365 days | 365 days         | Forever |
| `bars_1s` | 2 hours  | 2 hours          | 3 days  |

### Redis

Mostly a message bus: `bars:*`, `alerts:user:*`, `paper:user:*`. The one stored key is `alerts:memory`, the last update seen of each watched symbol. Losing Redis's data loses no user data.

## Data sources and their delay

| Source                                              | Live data                                                            |
| --------------------------------------------------- | -------------------------------------------------------------------- |
| Binance, Bybit, OKX, LBank, Coinbase, Kraken        | Streamed                                                             |
| US stocks and ETFs, indices, most forex (Yahoo)     | Streamed during the regular session, from an unofficial source       |
| Forex pairs against the dollar (Swissquote)         | Public bid quotes, no volume                                         |
| Commodity futures (Yahoo)                           | **About 10 minutes late**                                            |
| Hong Kong stocks (Yahoo)                            | Polled                                                               |
| Spot gold, silver, WTI (Swissquote, then Dukascopy) | Live bid quotes without volume, replaced hourly by Dukascopy's files |
| Brent spot (Dukascopy)                              | **Up to an hour late**                                               |

None of these is a licensed feed. Check each provider's terms before offering the data commercially.

## Decisions and why

- **One ingest process.** Every bar has one writer, so there is nothing to reconcile. The cost is a single point of failure; backfill closes the gaps.
- **Server-side intervals.** Chart, alerts and other clients see the same bars.
- **Own chart engine.** No licence limits, and full control over drawings and panes.
- **Indicators only in Rust.** One implementation for the chart, alerts and API, tested to 1e-9 against a Python reference.
- **No loops in ChartScript.** The cost of a stranger's script has a limit known at compile time.
- **Two migration systems.** Timescale needs plain SQL, app tables benefit from Drizzle. They never touch each other's tables.

## Where the brief or older documents differ from the code

| Claim                                                  | Code                                                                                    |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| No e-mail provider exists                              | Resend is implemented (`apps/api/src/lib/mailer.ts`). Production needs `RESEND_API_KEY` |
| PLAN.md describes planned parts                        | Where it differs from this file, this file is right                                     |
| README: 17 drawing tools, 11 intervals, four exchanges | The README was out of date and has been corrected                                       |
