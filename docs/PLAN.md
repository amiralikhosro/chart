# Charting Platform — Master Plan (TradingView-class, built better)

> Working codename: **TBD** (pick an original name — do NOT use "TradingView", its logo, colors, icons or copy; see §9 Legal).
> Plan date: 2026-11-29

---

## 1. What we are cloning — full TradingView feature inventory

### 1.1 Charting (Supercharts)

| Area                 | Features                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chart types          | Bars, Candles, Hollow candles, Heikin Ashi, Line, Line w/ markers, Step line, Area, HLC area, Baseline, Columns, High-Low, Volume candles, Renko, Kagi, Point & Figure, Line break, Range bars, Volume footprint, TPO / Market profile, Session volume profile                                                                                                                                                                                                                                                                                                                                           |
| Timeframes           | Ticks, seconds, minutes, hours, D/W/M, custom intervals, range bars; extended hours; session templates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Scales               | Auto/log/percent/indexed-to-100, multiple price scales, left/right, lock ratio, invert, merge/unmerge panes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Layouts              | 1–16 charts per layout, sync symbol / interval / crosshair / time / drawings, saved layouts, templates, chart snapshots & shareable links                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Drawing tools (110+) | Trend/ray/extended/horizontal/vertical lines, channels (parallel, regression, flat-top), pitchforks, Fibonacci (retracement, extension, fan, arcs, circles, time zones, spiral, wedge, channel), Gann (box, square, fan), patterns (XABCD, Cypher, ABCD, Head & Shoulders, triangle, three drives), Elliott waves, cycles, forecasting (long/short position, forecast, date/price range, bars pattern, ghost feed, projection), measure, brush/highlighter, shapes, arrows, text/notes/callouts/price labels/flags, icons/emoji; magnet, stay-in-drawing mode, lock/hide, object tree, favorites toolbar |
| Analysis             | Compare symbols, symbol math/spreads (`AAPL/MSFT`, `BTCUSD*2`), data window, crosshair info, price alerts on chart, bar replay, fundamentals overlay, seasonals, volume profile (fixed range, visible range, session, anchored), anchored VWAP, options volume profile                                                                                                                                                                                                                                                                                                                                   |
| Indicators           | 400+ built-ins (MA family, RSI, MACD, BB, Ichimoku, Supertrend, VWAP, ATR, Stoch, OBV, pivots, ZigZag, auto-fib, candlestick pattern recognition, …) + 100k+ community scripts; indicator-on-indicator                                                                                                                                                                                                                                                                                                                                                                                                   |

### 1.2 Pine Script & strategies

- Pine Script v6 language: series-based execution model, `request.security()` multi-timeframe/multi-symbol, `request.footprint()`, drawings (`line`, `box`, `label`, `table`, `polyline`), libraries (import/export), user-defined types, methods, maps/matrices, multiline strings (2026).
- Pine Editor: syntax highlighting, autocomplete, inline errors, versions, publish (open / protected / invite-only).
- Strategy Tester: performance summary, list of trades, equity curve, drawdown, deep backtesting, bar detalization (replaced Bar Magnifier, 2026), commission/slippage, properties, Pine Screener.

### 1.3 Markets & data

- Asset classes: stocks, ETFs, indices, futures, forex, crypto (CEX + DEX), bonds, economic indicators, options (chains + strategy builder).
- Symbol search, exchanges list, corporate actions (splits/dividends adjustment), fundamentals & financial statements, earnings/dividends/IPO/economic calendars, news flow, yield curves, heatmaps (stocks, crypto, ETFs), market overview pages per symbol.

### 1.4 Screeners, watchlists, alerts

- Screeners: stock, ETF, bond, crypto coins, CEX pairs, DEX pairs, forex, Pine Screener; hundreds of filter fields, saved screens, columns sets.
- Watchlists: multiple lists, sections, flags/colors, columns, hotlists, sharing, import/export, symbol details panel.
- Alerts: price, indicator, drawing (crossing trendline), strategy order fills, Pine `alert()`; conditions (crossing, entering channel, % change…); triggers once/every bar; delivery via app popup, push, email, SMS, webhooks; alert log; server-side evaluation 24/7.

### 1.5 Trading

- Broker integrations panel (order ticket, positions, orders, account manager), trade from chart (drag SL/TP), Depth of Market, Paper Trading simulator.

### 1.6 Social / community

- Ideas (published chart analyses with replay), Minds (short posts), Streams (live video), public chats/DMs, profiles, followers, reputation, script library, Leap trading competitions, education.

### 1.7 Platform

- Web, desktop (Electron-style), iOS/Android, embeddable widgets, keyboard shortcuts, light/dark themes, 20+ languages, plans (Free/Essential/Plus/Premium/Ultimate) with feature gating, AI Copilot on charts (launched Oct 2026).

---

## 2. How we make it _better_ (differentiators)

1. **One indicator engine everywhere** — written in Rust, compiled to WASM for the browser and native for servers. The same code computes indicators on the chart, evaluates alerts server-side, runs screeners and backtests → identical results, no drift.
2. **Open scripting** — our own Pine-like DSL (series semantics, _not_ Pine — see §9) **plus** TypeScript and Python indicators/strategies via a documented SDK. Scripts are git-versioned with diffs.
3. **GPU-capable rendering** — Canvas2D first, WebGL path for 1M+ bars / footprint / heatmap / volume profile with 60fps pan/zoom.
4. **Multiplayer charts** — real-time collaborative layouts (CRDT), shared cursors, comments pinned to bars.
5. **AI native** — natural language → screener/indicator/alert, "explain this chart", auto-annotation, AI review of a strategy (walk-forward, Monte Carlo, overfitting warnings).
6. **Pro backtesting** — tick/bar-level simulation, walk-forward optimization, parameter heatmaps, portfolio-level (multi-symbol) strategies — things TradingView lacks.
7. **Local-first** — layouts/drawings cached offline (IndexedDB), instant load, sync later.
8. **Generous free tier** — more charts per layout, more indicators per chart, no ad overlays.

---

## 3. Architecture

```
                         ┌───────────────────────── Clients ─────────────────────────┐
                         │ Web (Next.js)   Desktop (Tauri)   Mobile (React Native)    │
                         │   └─ @chart/core (TS canvas/WebGL) + @engine/wasm (Rust)   │
                         └──────────────┬───────────────────────────┬────────────────┘
                                 HTTPS / tRPC-REST              WebSocket (binary)
                         ┌──────────────▼──────────┐   ┌────────────▼─────────────┐
                         │ API (Node/TS, Fastify)  │   │ Realtime gateway (Rust)  │
                         │ auth, layouts, scripts, │   │ fan-out quotes/bars,     │
                         │ watchlists, social,     │   │ subscriptions, conflation│
                         │ billing (Stripe)        │   └────────────▲─────────────┘
                         └───┬───────────┬─────────┘                │ Redis Streams / NATS
                             │           │            ┌─────────────┴──────────────┐
                     Postgres│      Redis│            │ Market-data ingest (Rust)  │
                   (app data)│  (cache,  │            │ exchange/vendor adapters,  │
                             │  pubsub)  │            │ bar aggregation, normalize │
                ┌────────────▼───┐       │            └─────────────┬──────────────┘
                │ TimescaleDB    │◄──────┴──────────────────────────┘
                │ OHLCV hypertab.│   ClickHouse (ticks/footprint, phase 3)
                └────────────────┘
   Workers (Rust): alert evaluator · screener engine · backtest runner · script sandbox (WASM/wasmtime)
```

### 3.1 Stack decisions

| Concern          | Choice                                                                                                                           | Why                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Monorepo         | pnpm + Turborepo, Cargo workspace inside                                                                                         | shared types/packages, one CI                                                                                              |
| Web app          | Next.js (App Router) + React + TypeScript + Tailwind + Zustand + TanStack Query                                                  | SSR for SEO symbol pages, fast client chart workspace                                                                      |
| Chart engine     | **Phase 1: Lightweight Charts v5** (Apache-2.0) behind our own `ChartCore` interface; **Phase 3: own engine** (Canvas2D + WebGL) | v5 has panes, custom series, pane/series primitives → ship fast; interface lets us swap renderer without touching app code |
| Drawing tools    | Our own primitives-based tool framework (state machine per tool, hit-testing, anchors in time/price space)                       | 110+ tools need one consistent model                                                                                       |
| Indicators       | Rust crate `engine-core` → WASM (wasm-bindgen) + native                                                                          | single source of truth (§2.1)                                                                                              |
| Script language  | Own DSL: lexer/parser (Rust) → typed AST → bytecode VM with series semantics; sandboxed                                          | determinism, safety, speed                                                                                                 |
| Script editor    | Monaco + LSP built on the compiler                                                                                               | autocomplete, diagnostics                                                                                                  |
| API              | Node.js Fastify + tRPC (internal) + REST/OpenAPI (public)                                                                        | TS end to end                                                                                                              |
| Realtime         | Rust (tokio, axum) WebSocket gateway, binary frames (MessagePack/Protobuf), per-client conflation                                | 100k+ concurrent subs                                                                                                      |
| Bus              | Redis Streams initially → NATS JetStream at scale                                                                                |                                                                                                                            |
| DBs              | Postgres (app), TimescaleDB (bars, continuous aggregates 1m→1h→1D), Redis, ClickHouse (ticks, phase 3), S3 (snapshots, avatars)  |                                                                                                                            |
| Auth             | Better Auth / OAuth (Google, Apple, GitHub) + 2FA                                                                                |                                                                                                                            |
| Billing          | Stripe subscriptions + entitlements service                                                                                      | plan gating                                                                                                                |
| Desktop / mobile | Tauri / React Native (Expo)                                                                                                      | reuse TS packages                                                                                                          |
| Infra            | Docker, Kubernetes (or Fly/Render early), Terraform, GitHub Actions, OpenTelemetry + Grafana                                     |                                                                                                                            |
| Testing          | Vitest, Rust `cargo test` + property tests vs reference values (TA-Lib), Playwright E2E + visual regression of charts            |                                                                                                                            |

### 3.2 Monorepo layout

```
apps/
  web/              Next.js app (workspace, symbol pages, screeners, social)
  api/              Fastify API
  docs/             public docs + script language reference
services/           (Rust, Cargo workspace)
  ingest/           vendor adapters → normalized ticks/bars
  gateway/          WebSocket fan-out
  alerts/           alert evaluator
  screener/         screener engine
  backtest/         backtest runner
crates/
  engine-core/      indicators, bar aggregation, series math
  engine-wasm/      wasm-bindgen wrapper
  lang/             DSL lexer/parser/typechecker/VM
  lang-lsp/         language server
packages/
  chart-core/       ChartCore interface + adapters (LWC now, own engine later)
  chart-tools/      drawing tools framework
  ui/               design system (Tailwind + Radix)
  sdk/              public TS plugin/indicator SDK
  types/            shared types + protobuf schemas
infra/              docker-compose, k8s, terraform
```

---

## 4. Market data — the hardest non-code problem

| Asset class                 | Phase-1 source (dev / free-ish)                             | Production (licensed)                                     |
| --------------------------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| Crypto                      | Binance, Coinbase, Kraken, Bybit public WS/REST (free)      | same + CoinGecko/Kaiko for reference                      |
| US stocks/ETFs              | Alpaca (IEX feed), Polygon.io/Massive, Finnhub, Twelve Data | Polygon/Massive or direct SIP with redistribution license |
| Forex                       | OANDA, Twelve Data                                          | licensed FX aggregator                                    |
| Futures/indices             | Databento                                                   | Databento / CME licensing                                 |
| Fundamentals/calendars/news | Financial Modeling Prep, Finnhub, Benzinga                  | same, licensed                                            |

**Rules:** exchange data **redistribution to end users requires licenses** (display/non-display fees per user). Start with crypto (free, 24/7, perfect for testing realtime) then add equities via a vendor that allows redistribution. Store only what licenses permit.

---

## 5. Roadmap

| Phase                   | Duration (est.) | Scope                                                                                                                                                                                                                                         | Exit criteria                                  |
| ----------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **0. Foundations**      | 1–2 wks         | monorepo, CI, docker-compose (Postgres+Timescale+Redis), design system tokens, auth skeleton                                                                                                                                                  | `pnpm dev` boots everything                    |
| **1. Core chart MVP**   | 4–6 wks         | crypto ingest (Binance) → Timescale → history REST + realtime WS; chart workspace: candles/bars/line/area/Heikin Ashi, timeframes, symbol search, 20 core indicators (Rust/WASM), 15 core drawing tools, dark/light, saved layouts, watchlist | smooth 60fps on 100k bars, live updates <100ms |
| **2. Power charting**   | 6–8 wks         | multi-chart layouts + sync, all chart types incl. Renko/Kagi/P&F/range, 60+ drawing tools, compare & symbol math, volume profiles, bar replay, templates, keyboard shortcuts, alerts v1 (price/indicator, email/push/webhook)                 | feature parity with core Supercharts           |
| **3. Scripting**        | 8–10 wks        | DSL compiler + VM, Monaco editor + LSP, script library & publishing, strategy tester (equity, trades, metrics), TS SDK                                                                                                                        | port 50 classic indicators as scripts          |
| **4. Markets breadth**  | 6–8 wks         | equities/forex/futures vendors, fundamentals, calendars, news, screeners (stock/crypto/forex), heatmaps, symbol overview pages (SEO)                                                                                                          |                                                |
| **5. Trading & social** | 8 wks           | paper trading, broker API integrations (Alpaca, crypto exchanges), DOM, ideas/minds/profiles/follow, chats                                                                                                                                    |                                                |
| **6. Better-than**      | ongoing         | own WebGL engine, footprint/TPO, multiplayer layouts, AI copilot, walk-forward/Monte-Carlo, desktop (Tauri) + mobile, billing/plans                                                                                                           |                                                |

---

## 6. Performance budgets

- Initial chart render < 300 ms after data; pan/zoom 60 fps with 100k bars (Phase 1), 1M bars (own engine).
- Tick → screen p95 < 100 ms. History request p95 < 150 ms (cached).
- Indicator recompute on new bar O(1) incremental (stateful streaming indicators, not full recompute).
- Gateway: 100k concurrent sockets per cluster node group; conflate to 4–10 updates/s per symbol per client.

## 7. Correctness

- Every indicator tested against TA-Lib / reference CSVs (golden files) — tolerance 1e-9.
- Bar aggregation tested for sessions, DST, holidays, exchange timezones, partial bars.
- Backtests are deterministic and reproducible (seeded, versioned engine).
- Visual regression of chart snapshots in Playwright.

## 8. Security

- Script sandbox: WASM (wasmtime) with fuel/memory limits — no network/filesystem.
- Webhook alerts signed (HMAC); SSRF protection on outbound webhooks.
- Broker tokens encrypted (KMS), never reach client logs. Rate limits per user/IP. OWASP ASVS L2.

## 9. Legal guardrails (do not skip)

- **Original brand**: name, logo, colors, icons, marketing copy, and UI assets must be ours. Mimic _capabilities and UX patterns_, not trade dress.
- **Pine Script** is TradingView's proprietary language/trademark → our DSL is our own design; we may offer a _migration helper_, but don't market it as "Pine".
- **Lightweight Charts** is Apache-2.0: keep its license + attribution notice (required by its NOTICE). Do **not** use TradingView's _Advanced Charts / Trading Platform_ library (licensed, forbids competing products).
- Market data licensing (§4); financial disclaimers; GDPR/CCPA for user data.

---

## 10. Team: installed agency-agents (`.claude/agents/`, 51 agents)

Roster file: `docs/agency-agents.txt`.

| Workstream              | Agents to use                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planning / coordination | Agents Orchestrator, Senior Project Manager, Product Manager, Sprint Prioritizer, Software Architect                                                              |
| Chart engine & frontend | Frontend Developer, Data Visualization Engineer, WebAssembly Engineer, Rapid Prototyper, Internationalization Engineer                                            |
| Scripting language      | LSP/Index Engineer, Developer Tooling Engineer, Rust Refactoring Specialist, Senior Developer                                                                     |
| Backend, data, realtime | Backend Architect, API Platform Engineer, Data Engineer, Database Optimizer, Database Reliability Engineer, Realtime Collaboration Engineer                       |
| Accounts & money        | Identity & Access Engineer, Payments & Billing Engineer                                                                                                           |
| AI features             | AI Engineer                                                                                                                                                       |
| Infra & ops             | DevOps Automator, Platform Engineer, SRE, FinOps Engineer, Incident Response Commander, Git Workflow Master                                                       |
| Quality                 | Code Reviewer, Minimal Change Engineer, Test Automation Engineer, API Tester, Performance Benchmarker, Accessibility Auditor, Reality Checker, Evidence Collector |
| Design                  | UI Designer, UX Architect, UX Researcher, Brand Guardian, UI Finish-Gate Reviewer                                                                                 |
| Security                | Application Security Engineer, Security Architect, Secrets & Credential Hygiene Engineer, Penetration Tester                                                      |
| Domain                  | Financial Analyst, Investment Researcher, Technical Writer                                                                                                        |
| Desktop / mobile        | Desktop App Engineer, Mobile App Builder                                                                                                                          |

## 11. Skills

Project skills (`.claude/skills/`): see `docs/SKILLS.md`. Global design skills already available: impeccable, frontend-design, ui-ux-pro-max, emil-design-eng, design-reviewer, dataviz, web-design-guidelines, design-taste-frontend.

## 12. Immediate next steps

1. Pick the product name + brand direction (Brand Guardian + UI Designer).
2. Phase 0 scaffold: Turborepo + Cargo workspace + docker-compose.
3. Spike: Lightweight Charts v5 + Binance WS + 1 Rust/WASM indicator (EMA) end-to-end — validates the core architecture in ~1 week.
