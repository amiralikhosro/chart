# Charting platform (TradingView-class)

Master plan: `docs/PLAN.md` — read it before starting any workstream. Skills map: `docs/SKILLS.md`.

## Ground rules

- Original brand only: never use TradingView's name, logo, colors, icons or copy in the product. Our script language is our own DSL, not "Pine".
- Keep the Lightweight Charts Apache-2.0 license/NOTICE attribution. Never use TradingView's licensed Advanced Charts library.
- App code talks to `packages/chart-core` (`ChartCore` interface), never to lightweight-charts directly — the renderer will be swapped later.
- Indicators live in Rust `crates/engine-core` (compiled to WASM for the browser). Don't reimplement indicators in TS.
- Every indicator needs golden-file tests against reference values.
- Stack: pnpm + Turborepo, Next.js App Router, TypeScript strict, Tailwind, Zustand, TanStack Query; Rust (tokio/axum) services; Postgres + TimescaleDB + Redis.

## Agents and skills

- Specialist agents are in `.claude/agents/` (agency-agents, roster in `docs/agency-agents.txt`). Use the matching agent per workstream (table in PLAN.md §10).
- Load the relevant project skill before working in its area (see `docs/SKILLS.md`), e.g. `lightweight-charts` / `lightweight-charts-plugin-authoring` before chart or drawing-tool work.

## Commands

See README.md. Verify changes with `pnpm lint typecheck test` (turbo), `pnpm rust:check`, and `pnpm --filter @repo/web e2e` for UI changes. Rust binaries live in `~/.cargo/bin` (add to PATH).

- Market-data DDL is versioned SQL in `infra/postgres/migrations/` (TimescaleDB), applied by `services/ingest` on startup via `sqlx::migrate!`; app tables are Drizzle (`apps/api/src/db/schema.ts`) — never mix them. Rust uses runtime `sqlx::query` only (no compile-time macros: CI has no DB).
- Live bars: ingest streams only 1m + 1D from Binance and derives every other interval server-side (`services/ingest/src/aggregate.rs`): a bucket first seen mid-way publishes nothing until it is seeded from the DB, and every reconnect/gap backfill resets + reseeds. Weeks are Monday-aligned, months calendar (must match `time_bucket`). It publishes all intervals to `bars:{ticker}:{interval}`; clients replace the bar with the same time — never aggregate live bars in the browser.
- Venues (`services/ingest/src/venue.rs`): Binance, LBank, Bybit, OKX behind one enum (universe, tickers, forward-paged klines with an explicit next cursor, WS subscribe/parse/heartbeat). Groups key instruments by the venue's native symbol (`btc_usdt`, `BTC-USDT`); tickers are `EXCHANGE:BASEQUOTE`. Closes are inferred when a venue has no closed flag (LBank). Per-venue REST pacing keeps backfill inside public rate limits.
- Perpetuals are venues of their own (`BinancePerp`, `BybitPerp`, `OkxPerp`) on the same exchange: ticker suffix `.P`, `asset_class = 'futures'` (spot and perp universes untrack independently; settings keyed `INGEST_*_<VENUE_KEY>` e.g. `BINANCE_PERP`). Funding is polled into `symbol_stats.funding_rate` (OKX: per-instrument only, not stored). Binance futures streams are under `wss://fstream.binance.com/market`; OKX spot and swaps share one per-IP candle budget (pace accordingly). LBank's public perp API has no candles, so LBank perps aren't ingested.
- Universe & stats: `market.symbols.tier` (NULL = no longer tracked) and `market.symbol_stats` (24h, from `!miniTicker@arr`, batch-written every 5 s) back the screener/heatmap/symbol pages. Screener SQL builds filters as positional params and sorts from a whitelist (`apps/api/src/market/screener.ts`); keep it that way. Symbol page URLs use the `EXCHANGE-SYMBOL` slug.
- Backfill progress lives in `market.backfill_state`, not `max(ts)` (live writes the newest bar first).
- Bucketed queries must snap the lower bound with the same `time_bucket` call (else the oldest bucket is partial).
- Indicator conventions live in `crates/engine-core/tests/golden/gen.py` (independent Python reference → golden CSVs). Change an indicator ⇒ update the generator, regenerate, keep 1e-9.
- Study rendering: `packages/chart-core/src/study-plan.ts` decides tail/append/full updates; any history replacement bumps the chart's generation. Don't bypass it.
- `packages/engine-wasm/turbo.json` lists the Rust crates as build inputs — keep it in sync or turbo serves a stale WASM build from cache.
- Drawings: model/tools/geometry/time-map in `packages/chart-core/src/drawings/` (pure, unit-tested); `lwc-layer.ts` is the one LWC-specific piece. Points are time/price; `logicalToCoordinate` mis-handles fractional indices, so always go through the layer's `toPx` (interpolates). The layer lives on the price series — `setSeriesKind` must detach/re-attach it.
- Drawing tools are pure `ToolDef`s (`drawings/tools.ts` + `tools-more.ts`, helpers in `draw-utils.ts`): `draw`/`hit` get screen points, data points and `priceToY` (use it for price levels — pixel interpolation is wrong on log scales). `freehand` tools (brush) record a drag, `anchors: false` hides per-point handles, `defaultText` makes the properties bar show a text field. A new id goes in `TOOL_IDS`, the registry and `tool-icons.tsx`; the smoke test draws every tool at every point count.
- Multi-chart: `charts[]` in the store; `ticker/interval/seriesKind/studies` at the top level are mirrors of the ACTIVE chart (update via the store setters, never directly). Per-chart UI reads `useWorkspace(s => s.charts.find(c => c.id === id))`. Cross-chart sync goes through `lib/sync-bus.ts`; chart-core reports only user-caused crosshair/range changes (no echo loops). `LayoutState` is v2; v1 is upgraded by the zod transform.
- ChartScript lives in `crates/lang` (no loops by design — keep it that way: scripts from other users run in your browser). Library scripts in `apps/web/src/lib/script-library.ts` are a regression suite: each must compile without warnings and plot values. Script studies are `{ type: 'script', source, params }`.
- The LWC time scale is the union of all series' times: `setBars` clears study data first so a new interval/symbol isn't fitted to stale timestamps.
- LWC line series join across whitespace; chart-core hides bridges by making the point before a gap transparent (segment color = starting point's color).
- Pointer picks on the chart (replay start) use our own pointer events + `chart.timeAtClient`, not LWC `subscribeClick` (it drops a press within its double-click window).
- Account layouts: every server write goes through `apps/web/src/lib/layout-sync.ts` (serialized queue + generation guard + `stable()` comparisons; jsonb re-sorts keys). Never call `layoutsApi` mutations from components. Workspace persistence key stays `workspace:v1`; schema changes bump `version` + `migrateWorkspace`.
- Indicator instances are keyed by `uid`; param changes must change `StudySpec.revision`.
- Alerts: DDL in Drizzle (`alert`, `alert_event`); `services/alerts` uses runtime SQL only. Evaluation logic is pure in `services/alerts/src/engine.rs` (wick-aware via `on_bar`); firing is idempotent via the guarded UPDATE (status + cooldown in the predicate). API writes must `pg_notify('alerts_changed', userId)`. Webhooks go through `ssrf::resolve` and a pinned resolver — never call reqwest on a user URL directly.
- Drawing alerts (`alert.kind = 'drawing'`): the alert stores its own copy of the line (`line` jsonb: t1<t2, p1, p2, extend none/left/right/both; `lineFromDrawing` in `apps/web/src/lib/drawing-alerts.ts`) and is evaluated with price alerts on live 1m updates; the level is the line's price at the tick's wall-clock time (`engine::Line::level_at`, mirrored by `lineLevelAt` in @repo/types), no level outside a segment. Web Push: VAPID keys in `.env` (`pnpm vapid`), subscriptions in `push_subscription` (API `/v1/push/*`), sent by `services/alerts/src/push.rs` after each fire; endpoints are allowlisted to the browser push services in BOTH the API and the service (untrusted URLs). 404/410 deletes the subscription. Service worker: `apps/web/public/sw.js`.
- Script drawings: `line/label/box` statements append objects in the VM (`Output.drawings`, x = bar index, newest 500 per kind kept; no handles by design). The web maps x to time with `TimeMap.logicalToTimeExact` (`lib/scripts.ts mapDrawings`) and chart-core draws them with `ScriptDrawingsLayer` on the study's first plot series, or an invisible anchor series for drawing-only scripts (the layer's `autoscaleInfo` keeps them in range).
- Script alerts (`alert.kind = 'script'`): ChartScript `alert(cond, "msg")` conditions run by `services/alerts/src/script.rs` on closed bars (`bars:*` with `"closed":true`), over DB history + the just-closed bar merged in (the DB lags the stream). One fire per bar via the guarded UPDATE on `last_triggered_at`. Indicator alerts are generated ChartScript (`apps/web/src/lib/indicator-alerts.ts`); the API validates scripts with the same WASM compiler (`apps/api/src/lib/script-check.ts`) — rebuild WASM (`pnpm wasm`) after language changes.
- Paper trading: app tables (`paper_*`) are Drizzle; `services/broker` fills orders with runtime SQL in ONE transaction per fill (order row locked + `status = 'open'` guard ⇒ idempotent; account/positions locked). Triggering is pure in `services/broker/src/engine.rs`: new/reloaded orders are checked against the last price only (never against wicks from before they existed); limits fill at their price or better on a gap, stops at theirs or worse. Accounting is pure in `ledger.rs` (signed positions, 1× margin at entry). API writes must `pg_notify('paper_changed', accountId)`; the broker publishes `paper:user:{userId}` events, forwarded over SSE. Order lines are `draggable` price lines (`ChartCore.onPriceLineDrag`).
- Brick chart types (renko/line-break/kagi/pnf/range) are computed in `engine-core/src/bricks.rs` (golden-tested) and applied in chart-view's feed sink via `BrickView` (`apps/web/src/lib/bricks.ts`): the chart, studies and legend all see bricks; params are fixed per series (ATR(14) at load). `setSeriesKind` must add the new series before removing the old (LWC drops empty panes).
- Chart colors must be resolved to rgba before reaching the renderer (`apps/web/src/lib/css-color.ts`); tokens are oklch.
- Resource limits for untrusted scripts (other users' published scripts, script alerts): parser `MAX_NESTING` 48 / `MAX_TREE_DEPTH` 200 (checker, compiler and VM recurse over the tree; a native overflow aborts services/alerts), `MAX_TA_CALLS` 128, TA windows clamped to `ta::MAX_LENGTH` 5000, 64 drawing statements, 64 KB source. services/alerts runs scripts with `spawn_blocking` behind a 2-slot semaphore; 20 script alerts per user. Keep these when extending the language.
- API abuse limits: `@fastify/rate-limit` (600/min/IP, tests raise it), Better Auth rate limits keyed on `x-client-ip` set from the socket by the auth bridge (client X-Forwarded-For is stripped), ≤6 SSE streams per user and kind, screener offset ≤ 10 000, depth failures cached 5 s. Gateway: tickers ≤ 40 chars, 4 KiB messages, idle topics pruned every 30 s. Web pages send `frame-ancestors 'none'` and related headers (`next.config.ts`); a full script CSP still needs nonces.
- Long-lived reconnect loops (gateway, alerts, broker) reset their backoff after a connection that lived > 60 s.
- TypeScript is pinned to ~6.0 because typescript-eslint 8.x does not support TS 7 yet; revisit when it does.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:

- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
