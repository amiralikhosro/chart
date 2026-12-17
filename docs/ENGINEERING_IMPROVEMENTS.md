# Engineering improvements

Date: 2026-12-17. Branch: `improve/engineering-pass-2`. This is the second pass, after the production audit. It covers only problems found since then.

Related: [ARCHITECTURE.md](ARCHITECTURE.md) · [ROADMAP.md](ROADMAP.md) · [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) · [script-language.md](script-language.md)

**Measured** means a number was taken from a running system or a benchmark. **Expected** means it follows from the code and was not measured.

## Behaviour that changed

These change what an account or an alert does.

| Area          | Before                                                                     | Now                                                                                                  |
| ------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Paper trading | Closing a position with an order that had TP/SL left those two orders open | TP/SL are created only for the part that opened a position                                           |
| Paper trading | Reversing into a smaller position skipped the balance check                | The new side must be affordable                                                                      |
| Paper trading | TP/SL were checked against the order's own price                           | They are checked against the price it would fill at. More orders are refused                         |
| Paper trading | When one update reached both TP and SL, either could fill                  | SL fills: which came first is unknown, so the worse one is taken                                     |
| Alerts        | A script that no longer ran stayed "active"                                | It is paused and the reason is shown. Resuming it is refused until the script runs                   |
| Alerts        | Webhooks cut off by a restart were lost                                    | They are sent once more. A receiver can get the same event twice: compare `id`                       |
| ChartScript   | `a and b` skipped `b` when `a` was false                                   | Both sides always run, so a `ta.*` call in `b` sees every bar. Some scripts give more signals        |
| ChartScript   | `math.max/min` ignored `na`                                                | The result is `na`                                                                                   |
| Indicators    | VWAP started in the middle of a day with a wrong value                     | It starts at the first whole day (UTC)                                                               |
| Market data   | LBank spot bars could open outside their own high and low                  | The open is moved into the range. High and low are never widened for it, as that would trigger stops |

## Market data

| #   | Problem and root cause                                                                                                                                                                                                                       | Fix                                                                                                             | Test                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| M1  | **LBank spot stood still for minutes.** A dead connection was noticed after 300 s, based on the belief that LBank does not answer pings. It does: 13 of 14 were answered. Measured over 62 minutes: 63 stalls, about 26% of connection time. | 60 s for every venue (`live.rs IDLE`)                                                                           | None; see "Live check"                                            |
| M2  | **Finished LBank minutes were stored incomplete.** LBank does not mark a bar as final, and its last push often misses the last trades: 15 of 36 minutes differed from LBank's own history.                                                   | Finished bars are fetched again every 10 minutes                                                                | `tests/store.rs` (which version wins)                             |
| M3  | **Impossible candles.** 10,480 LBank minutes in 7 days opened outside their own range, by up to 12.1%: the venue sends the previous close as the open. 841 Yahoo forex days closed outside theirs.                                           | `Bar::consistent`, applied wherever bars enter                                                                  | `binance.rs`, `venue.rs`                                          |
| M4  | **Intervals above 1m paused after a reconnect** until the slowest symbol of the group was backfilled (OKX: about 10 minutes at start).                                                                                                       | Each symbol continues when its own history is complete                                                          | `symbols_become_ready_one_by_one`                                 |
| M5  | **Bars without a trade in their last minute never closed**, so script alerts did not run for them.                                                                                                                                           | They close with the next bar, or 15 s after their end (120 s polled venues, 25 min quote-based markets)         | `a_bucket_without_its_last_minute_closes_once`                    |
| M6  | **A Redis outage stopped database writes**, because the socket loop waited for every publish: 9.45 s each (measured).                                                                                                                        | One attempt, then a pause (`outage.rs`)                                                                         | `publishing_into_a_dead_redis_does_not_hold_the_caller`           |
| M7  | **A Postgres outage froze live charts**, because each write waited 30 s (measured).                                                                                                                                                          | Own connection pool with a 2 s limit; writes pause 5 to 30 s and keep their rows                                | `outage.rs` (the pause); no test with a real outage               |
| M8  | **Daily bars of spot metals and oil went stale**: the hourly files updated only the minutes.                                                                                                                                                 | The day is rebuilt from its minutes, unless minutes are still missing                                           | `tests/store.rs`                                                  |
| M9  | **Yahoo outages over 30 minutes left permanent holes**, as only the last 30 minutes were asked for.                                                                                                                                          | Everything since the last answer is asked for, up to 7 days                                                     | `an_outage_is_asked_back_in_full`                                 |
| M10 | **History loading gave up after six failures** until a restart.                                                                                                                                                                              | Failed symbols are tried again every 10 minutes                                                                 | `what_keeps_failing_is_reported_and_still_retried_until_it_works` |
| M11 | **New listings appeared only after a restart**, and a venue started without REST stayed on its stored list.                                                                                                                                  | Checked daily, or every 10 minutes when started from the stored list. If symbols changed, that venue reconnects | None                                                              |
| M12 | **Kraken from the stored list asked for `BTC-USD`**, which it does not know.                                                                                                                                                                 | `XBTUSD`                                                                                                        | `stored_symbols_keep_their_native_names`                          |

Bars that were stored wrong before are only corrected where history is fetched again. Nothing in the database was rewritten.

## Alerts and paper trading

| #   | Problem and root cause                                                                                                           | Fix                                                                                               | Test                                                                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Leftover TP/SL after closing (see above) could close part of a later position.                                                   | `services/broker/src/db.rs`                                                                       | `tests/fill.rs`; fails on the old code                                                                                                          |
| T2  | A fill that failed on a short database outage was checked again against the last price only. A stop hit by a wick was forgotten. | The same fill is retried after 1, 4 and 10 s                                                      | `a_fill_survives_a_short_database_outage_but_not_a_refusal`                                                                                     |
| T3  | Crossings during a restart shorter than 30 s, or while only the venue was disconnected, were missed.                             | The last update of each watched symbol is kept in Redis; skipped minutes are looked up in history | `a_restart_within_a_minute_misses_nothing_and_repeats_nothing`, `a_hole_in_the_stream_is_noticed_once_and_not_fired_twice`, `tests/recovery.rs` |
| T4  | A sloped line that passed a price standing still did not fire.                                                                   | The old price is compared with where the line was then                                            | `a_line_that_overtakes_a_still_price_crosses_it`                                                                                                |
| T5  | An alert edited during an outage could fire for a move before the edit.                                                          | `alert.armed_at`                                                                                  | `crossings_during_an_outage_fire_once_afterwards`                                                                                               |
| T6  | Webhooks and pushes under way were dropped on a restart; a push was tried once.                                                  | The service waits up to 8 s, resends unfinished webhooks, and tries a push three times            | `tests/recovery.rs` (which are resent)                                                                                                          |
| T7  | Script alerts saw other bars than the chart on quiet symbols: the chart fills quiet minutes.                                     | Filled the same way                                                                               | `quiet_minutes_are_flat_bars_but_long_holes_stay`                                                                                               |
| T8  | Broken scripts and failing webhooks were not shown.                                                                              | Shown in the alert list                                                                           | API route test; the list itself has none                                                                                                        |

Migration `0011_alert_errors.sql` adds two columns to `alert` and changes no existing data.

### What the paper simulation assumes

Orders fill completely, without spread, slippage or delay. The fee is 0.1%. A stop fills at its price, or at the open when a new bar opens beyond it. Positions need their full value as margin at entry; there is no liquidation and no funding. Sizes are not rounded to the venue's steps. Wicks while the broker was down are ignored.

## ChartScript and indicators

- `and`/`or` skipped their right side. In a 3,000-bar example that gave 38 signals instead of 58, with 66 bars wrong. Skipping froze the state of `ta.*` calls.
- On a flat price, rounding left averages slightly off. Bollinger alerts fired falsely on 333 of 500 bars and price/average crosses on 113. Both are 0 now. Averages also no longer drift over long histories.
- Alerts calculated nested windows such as `ta.sma(ta.sma(…))` on too little history, so they differed from the chart.
- Brick charts could repeat a time, and used a fixed tolerance that was wrong for very cheap or expensive coins.
- The editor now explains common mistakes: `&&`, `+=`, loops, unclosed brackets, misspelled names. Options that have no effect and comparisons with `na` are warnings, not errors, so that saved scripts keep running.

Tests: `crates/lang/tests/regressions.rs`, including 20,000 random scripts.

## Web app

- **Lost work.** Edits made just before closing a tab, or while the server was unreachable, were overwritten at the next start. They are now kept and saved, as a separate layout if the account's copy moved on. Two guest tabs no longer overwrite each other's drawings.
- **Blocked or full browser storage** broke the page. It now works without saving and says so once.
- **One crashing chart** took the whole grid with it. It now shows a message and a reload button in its own cell. Errors inside a frame's drawing code are not caught by this.
- **Invented candles after sleep.** A chart waking up drew flat bars over the gap: 1,300 at 1s, 220 at 1m after 12 hours. It now loads the gap.
- **Order ticket** refilled a price the user had just cleared. **Delete all** in the Objects panel needed one undo per drawing. **Order book** showed 0 for small sizes in 8 of 14 rows.
- Layouts over 512 KB could not be saved; the limit is 2 MB. Signing out removes this device's push subscription.

Tests: `device-state.test.ts`, `chart-feed.test.ts`, `format.test.ts`, `scripts.test.ts`, `indicators.test.ts`, and browser tests for blocked storage, a crashing chart, undo and the ticket.

## Chart engine

| What                                                             | Before                               | After         |
| ---------------------------------------------------------------- | ------------------------------------ | ------------- |
| Heikin Ashi, one live update on 10,000 bars (median)             | 1.4 ms                               | 0.5 to 0.7 ms |
| Heikin Ashi, one live update on 100,000 bars (median)            | 5.6 ms                               | 0.6 to 0.8 ms |
| Moving a daily chart by one bar: a visible date label disappears | 3 to 83% of steps, depending on zoom | 0 to 0.2%     |

Measured in Chromium on a development machine with other programs running: one run before, three after. Other timings (loading, moving, zooming out, 200 drawings) changed less than they vary between runs, so **no improvement is claimed** for them.

Also fixed: the crosshair copied from another chart stayed at its old place when this chart moved (no test), brush strokes were stored with every mouse point, and a theme change removed the volume profile.

Run it with `pnpm --filter @repo/web bench`.

## Live check

Measured on the local stack against LBank's own history, 2026-12-17, 21:51 to 22:13 UTC. Ingest followed five coins per venue, not the full list of about 850 LBank spot symbols.

- **M1:** no LBank spot connection had to reconnect. The longest pause of BTCUSDT was 25 s. Before, connections were dead about 26% of the time, with the full list. No connection died during the check, so the 60 s limit itself was not used.
- **M2:** 6 of 66 finished minutes missed their last trades at first. After the 10-minute fetch all 6 equalled LBank's history. One newer minute of 92 still waited for its fetch.
- **M3:** none of 96 minutes opened or closed outside its range.

Not checked: LBank spot with the full list, where connections carry far more symbols.

## Tests

Run on 2026-12-17 on the final code:

| Check                                                        | Result                         |
| ------------------------------------------------------------ | ------------------------------ |
| `pnpm lint typecheck test`                                   | 15 of 15 tasks; 466 tests      |
| `pnpm rust:check` (format, clippy, tests)                    | Passed                         |
| Database tests of alerts, broker, ingest (empty TimescaleDB) | Passed                         |
| Browser tests (Playwright, Chromium)                         | 38 of 38, with a simulated API |

On the running stack, a price alert was created, the alerts service restarted, and the alert deleted. The service loaded the alert again and stored the last price it saw.

Not run: GitHub CI with these changes, Firefox and Safari, a load test with many users, real push delivery, and a real outage of Redis or Postgres under load.

## Remaining risks

- **No TLS, backups or monitoring.** These need a decision and a server; see the roadmap. Monitoring would have found M1 and M2.
- **Scripts run on the page's main thread.** A heavy one still blocks input.
- **Slow clients can miss the last update of a bar.** The gateway drops messages for a client that cannot keep up. The bar is right after the next history load.
- **LBank's 1-second volume is about 12% below its minutes.** Not explained yet.
- **Script and drawing alerts do not catch up** after an outage; only price alerts do.
- **Daily symbol check.** When symbols changed, a venue reconnects and loses a few seconds of 1-second bars.
- **Paper trading** in EUR or JPY pairs is still not converted, so such orders stay refused.
