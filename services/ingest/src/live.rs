//! Live kline streams. Symbols are split into connection groups; each group subscribes to
//! the native 1m and 1D klines of its symbols, writes them to the base tables in batches,
//! derives every other interval (`aggregate.rs`) and publishes all of them to Redis.
//! Every (re)connect triggers a gap backfill; derived intervals publish again once the
//! group's history is contiguous (backfill done) and their buckets are seeded from it.
//!
//! For the most liquid symbols the group also follows the venue's trade stream: trades move
//! the open 1m/1D bar between kline pushes (Binance spot klines come every ~2 s), and the
//! changed bars are published every [`PUBLISH_EVERY`]. Klines stay authoritative: a closed
//! kline replaces the bar; an open one is merged (extremes, volume, the trades' newer close).
//! A trade starts the next bar only once the venue has closed the previous one.
//!
//! Those same trade streams also build native 1-second bars (`bars_1s`): trades alone open
//! and close each second (no venue 1s kline). History exists only for trade-stream symbols
//! and only for the retention window.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use futures_util::{SinkExt, StreamExt};
use redis::aio::ConnectionManager;
use serde::Serialize;
use sqlx::PgPool;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::aggregate::{Aggregator, Derived, FROM_DAY};
use crate::backfill::Backfiller;
use crate::binance::Bar;
use crate::store::{self, Table};
use crate::venue::{Trade, Venue, WsMsg};
use crate::{Instrument, channel, proxy};

/// Message published to Redis and forwarded verbatim to browsers by the gateway.
#[derive(Serialize)]
pub struct BarMsg<'a> {
    pub op: &'static str,
    pub ticker: &'a str,
    pub interval: &'a str,
    pub closed: bool,
    pub bar: Bar,
}

/// Base-table writes are batched across symbols at this cadence.
const FLUSH_EVERY: Duration = Duration::from_secs(1);
/// Trade-driven bar updates are coalesced and published at this cadence (per symbol, the
/// latest state: highs and lows in between are kept in the bar).
const PUBLISH_EVERY: Duration = Duration::from_millis(100);
/// Client keepalive cadence for venues that need one (Bybit, OKX drop idle sockets).
const HEARTBEAT_EVERY: Duration = Duration::from_secs(20);

pub struct Group {
    pub name: String,
    pub venue: Venue,
    pub pool: PgPool,
    pub redis: ConnectionManager,
    pub backfiller: Arc<Backfiller>,
    pub backfill_done: mpsc::UnboundedReceiver<u64>,
    /// Instruments by the venue's symbol spelling.
    by_symbol: HashMap<String, Instrument>,
    /// Newest bar per (symbol, `is_minute`) and whether its close was published: venues
    /// without a "closed" flag get one when the next bar starts.
    open_bars: HashMap<(i32, bool), (Bar, bool)>,
    agg: Aggregator,
    /// Unwritten base bars, keyed by (symbol, time): a closed bar and the next one's first
    /// update can both be pending.
    dirty: HashMap<(i32, bool, i64), Bar>,
    /// Newest source bar time seen per (symbol, `is_minute`): the seed boundary.
    latest: HashMap<(i32, bool), i64>,
    /// Backfill trigger of the current connection, and whether a pass has covered it.
    generation: u64,
    contiguous: bool,
    /// Symbols whose trade stream is followed.
    trade_natives: Vec<String>,
    /// Tickers by instrument id (publishing trade-driven updates).
    tickers: HashMap<i32, String>,
    /// Open bars (by start time) that trades have moved since the last kline.
    traded: HashMap<(i32, bool), i64>,
    /// Bars changed by trades and not yet published.
    touched: HashSet<(i32, bool)>,
    /// Open 1s bar per symbol (trade-stream symbols only).
    open_1s: HashMap<i32, Bar>,
    /// 1s bars awaiting DB write, keyed by (symbol, time).
    dirty_1s: HashMap<(i32, i64), Bar>,
    /// Symbols whose open 1s bar changed since the last publish tick.
    touched_1s: HashSet<i32>,
    /// 1s bars that just closed (publish with `closed: true` on the next tick).
    closed_1s: Vec<(i32, Bar)>,
}

impl Group {
    pub fn new(
        name: String,
        venue: Venue,
        pool: PgPool,
        redis: ConnectionManager,
        backfiller: Arc<Backfiller>,
        backfill_done: mpsc::UnboundedReceiver<u64>,
    ) -> Self {
        let by_symbol: HashMap<String, Instrument> = backfiller
            .insts
            .iter()
            .map(|i| (i.native.clone(), i.clone()))
            .collect();
        let trade_natives = by_symbol
            .values()
            .filter(|i| i.trades)
            .map(|i| i.native.clone())
            .collect();
        let tickers = by_symbol
            .values()
            .map(|i| (i.id, i.ticker.clone()))
            .collect();
        Self {
            name,
            venue,
            pool,
            redis,
            backfiller,
            backfill_done,
            by_symbol,
            open_bars: HashMap::new(),
            agg: Aggregator::default(),
            dirty: HashMap::new(),
            latest: HashMap::new(),
            generation: 0,
            contiguous: false,
            trade_natives,
            tickers,
            traded: HashMap::new(),
            touched: HashSet::new(),
            open_1s: HashMap::new(),
            dirty_1s: HashMap::new(),
            touched_1s: HashSet::new(),
            closed_1s: Vec::new(),
        }
    }

    pub async fn run(mut self) {
        let symbols: Vec<String> = self.by_symbol.keys().cloned().collect();
        let url = self.venue.ws_url(&symbols, &self.trade_natives);
        let subscribe = self.venue.subscribe_messages(&symbols, &self.trade_natives);
        let mut backoff = Duration::from_secs(1);
        loop {
            match proxy::connect(&url).await {
                Ok(mut ws) => {
                    let mut sent = Ok(());
                    for m in &subscribe {
                        sent = ws.send(Message::Text(m.clone().into())).await;
                        if sent.is_err() {
                            break;
                        }
                    }
                    if let Err(e) = sent {
                        tracing::warn!(group = %self.name, error = %e, "subscribe failed");
                        tokio::time::sleep(backoff).await;
                        backoff = (backoff * 2).min(Duration::from_secs(60));
                        continue;
                    }
                    tracing::info!(group = %self.name, venue = self.venue.exchange(), symbols = symbols.len(), "stream connected");
                    backoff = Duration::from_secs(1);
                    // Subscribed first, then backfilled: no gap between history and live.
                    // Updates missed while disconnected invalidate every running bucket.
                    self.agg.reset();
                    // Bars from before the disconnect are stale: never publish them as closes.
                    self.open_bars.clear();
                    self.traded.clear();
                    self.touched.clear();
                    self.open_1s.clear();
                    self.touched_1s.clear();
                    self.closed_1s.clear();
                    self.contiguous = false;
                    self.generation = self.backfiller.trigger();
                    if let Err(e) = self.consume(ws).await {
                        tracing::warn!(group = %self.name, error = %e, "stream ended");
                    }
                }
                Err(e) => tracing::error!(group = %self.name, error = %e, "stream connect failed"),
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(60));
        }
    }

    async fn consume(&mut self, mut ws: proxy::Ws) -> Result<()> {
        let mut tick = tokio::time::interval(FLUSH_EVERY);
        let mut publish_tick = tokio::time::interval(PUBLISH_EVERY);
        publish_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut last_msg = tokio::time::Instant::now();
        let mut last_beat = tokio::time::Instant::now();
        let mut unparsed = 0;
        loop {
            tokio::select! {
                msg = ws.next() => {
                    last_msg = tokio::time::Instant::now();
                    match msg {
                        Some(Ok(Message::Text(text))) => match self.venue.parse_ws(&text) {
                            WsMsg::Kline { native, interval, bar, closed } => {
                                self.handle(&native, interval, bar, closed).await;
                            }
                            WsMsg::Trades { native, trades } => self.on_trades(&native, &trades),
                            WsMsg::Reply(reply) => ws.send(Message::Text(reply.into())).await?,
                            WsMsg::Other => {
                                if unparsed < 3 {
                                    unparsed += 1;
                                    tracing::debug!(group = %self.name, msg = %text.chars().take(300).collect::<String>(), "unrecognized message");
                                }
                            }
                        },
                        Some(Ok(Message::Close(frame))) => anyhow::bail!("closed by server: {frame:?}"),
                        Some(Ok(_)) => {}
                        Some(Err(e)) => return Err(e.into()),
                        None => anyhow::bail!("stream ended"),
                    }
                }
                _ = publish_tick.tick(), if !self.touched.is_empty() => {
                    self.publish_touched().await;
                }
                Some(covers) = self.backfill_done.recv() => {
                    if covers >= self.generation && !self.contiguous {
                        self.contiguous = true;
                        // The pass rewrote bars buckets may already include: start over.
                        self.agg.reset();
                        tracing::info!(group = %self.name, "history contiguous; seeding derived intervals");
                    }
                }
                _ = tick.tick() => {
                    // Binance silently stalls sometimes: reconnect when nothing arrives.
                    let idle = self.venue.idle_timeout();
                    if last_msg.elapsed() > idle {
                        anyhow::bail!("idle for {idle:?}");
                    }
                    if let Some(beat) = self.venue.heartbeat()
                        && last_beat.elapsed() >= HEARTBEAT_EVERY
                    {
                        last_beat = tokio::time::Instant::now();
                        ws.send(Message::Text(beat.into())).await?;
                    }
                    self.flush().await;
                    if self.contiguous {
                        self.seed_pending().await;
                    }
                }
            }
        }
    }

    async fn flush(&mut self) {
        if self.dirty.is_empty() && self.dirty_1s.is_empty() {
            return;
        }
        let (mut minute, mut day) = (Vec::new(), Vec::new());
        for ((id, is_minute, _), bar) in self.dirty.drain() {
            if is_minute {
                minute.push((id, bar));
            } else {
                day.push((id, bar));
            }
        }
        for (table, mut rows) in [(Table::Minute, minute), (Table::Day, day)] {
            // Key order, like the backfill's per-symbol time-ordered writes: concurrent
            // upserts then lock rows in the same order instead of deadlocking.
            rows.sort_by_key(|(id, b)| (*id, b.time));
            if let Err(e) = store::upsert_bars_multi(&self.pool, table, &rows).await {
                tracing::warn!(group = %self.name, error = %e, rows = rows.len(), "batch upsert failed; retrying next flush");
                // Keep the rows unless a newer update for the same bar arrived meanwhile.
                let is_minute = matches!(table, Table::Minute);
                for (id, bar) in rows {
                    self.dirty.entry((id, is_minute, bar.time)).or_insert(bar);
                }
            }
        }
        if !self.dirty_1s.is_empty() {
            let mut rows: Vec<(i32, Bar)> = self
                .dirty_1s
                .drain()
                .map(|((id, _), bar)| (id, bar))
                .collect();
            rows.sort_by_key(|(id, b)| (*id, b.time));
            if let Err(e) = store::upsert_bars_multi(&self.pool, Table::Second, &rows).await {
                tracing::warn!(group = %self.name, error = %e, rows = rows.len(), "1s batch upsert failed; retrying next flush");
                for (id, bar) in rows {
                    self.dirty_1s.entry((id, bar.time)).or_insert(bar);
                }
            }
        }
    }

    /// Seed every bucket that saw an update without one. Base bars are flushed first, so
    /// the seed sees every closed source bar before the boundary.
    async fn seed_pending(&mut self) {
        let pending = self.agg.take_pending();
        if pending.is_empty() {
            return;
        }
        let (mut minute, mut day) = (Vec::new(), Vec::new());
        for (id, iv) in pending {
            let is_minute = !FROM_DAY.contains(&iv);
            if let Some(&boundary) = self.latest.get(&(id, is_minute)) {
                if is_minute {
                    minute.push((id, iv, boundary));
                } else {
                    day.push((id, iv, boundary));
                }
            }
        }
        let mut seeded = HashSet::new();
        for (table, keys) in [(Table::Minute, minute), (Table::Day, day)] {
            match store::seeds(&self.pool, table, &keys).await {
                Ok(seeds) => {
                    for (id, iv, seed) in seeds {
                        self.agg.seed(id, iv, seed);
                        seeded.insert((id, matches!(table, Table::Minute)));
                    }
                }
                // The keys become pending again on their next update and retry then.
                Err(e) => tracing::error!(group = %self.name, error = %e, "seeding failed"),
            }
        }
        // The seed covers stored bars *before* the boundary (the newest source bar seen).
        // That bar itself must be counted now: if it already closed, the next update is the
        // following bar and it would otherwise be skipped for the rest of the bucket.
        for (id, is_minute) in seeded {
            if let Some(&(bar, closed)) = self.open_bars.get(&(id, is_minute)) {
                self.agg.on_source(id, is_minute, bar, closed);
            }
        }
    }

    async fn handle(&mut self, native: &str, interval: &'static str, bar: Bar, closed: bool) {
        let Some(inst) = self.by_symbol.get(native) else {
            return;
        };
        let (id, ticker) = (inst.id, inst.ticker.clone());
        let is_minute = interval == "1m";
        // A new bar while the previous one's close was never published: publish it now.
        if let Some(&(prev, sent)) = self.open_bars.get(&(id, is_minute))
            && bar.time > prev.time
            && !sent
        {
            self.process(id, &ticker, interval, prev, true).await;
        }
        let prev = self.open_bars.get(&(id, is_minute)).map(|(b, _)| *b);
        if prev.is_some_and(|p| bar.time < p.time) {
            return; // stale
        }
        // Trades may be ahead of this kline (pushed every ~2 s): keep what they added.
        let bar = match prev {
            Some(ours)
                if !closed
                    && ours.time == bar.time
                    && self.traded.get(&(id, is_minute)) == Some(&bar.time) =>
            {
                merge_kline(ours, bar)
            }
            _ => bar,
        };
        if closed
            || self
                .traded
                .get(&(id, is_minute))
                .is_some_and(|&t| t != bar.time)
        {
            self.traded.remove(&(id, is_minute));
        }
        self.touched.remove(&(id, is_minute));
        self.open_bars.insert((id, is_minute), (bar, closed));
        self.process(id, &ticker, interval, bar, closed).await;
    }

    /// Trades move the open 1m and 1D bars; publishing waits for the next publish tick.
    /// Trade-stream symbols also accumulate native 1s bars (trade-authoritative).
    fn on_trades(&mut self, native: &str, trades: &[Trade]) {
        let Some(id) = self.by_symbol.get(native).map(|i| i.id) else {
            return;
        };
        for t in trades {
            for (is_minute, period) in [(true, 60), (false, 86_400)] {
                let key = (id, is_minute);
                let Some(&(bar, closed)) = self.open_bars.get(&key) else {
                    continue; // no kline yet: nothing to extend
                };
                if let Some(next) = apply_trade(bar, closed, period, t) {
                    // A new bar (the venue closed the previous one) starts open.
                    let still_closed = next.time == bar.time && closed;
                    self.open_bars.insert(key, (next, still_closed));
                    self.traded.insert(key, next.time);
                    self.touched.insert(key);
                }
            }
            self.apply_trade_1s(id, t);
        }
    }

    /// Fold a trade into the open 1s bar (or open a new one when the second advances).
    fn apply_trade_1s(&mut self, id: i32, t: &Trade) {
        let bucket = t.time_ms.div_euclid(1000);
        let open = self.open_1s.get(&id).copied();
        // Late trade for a second still in dirty: widen that historical bar.
        if open.is_some_and(|b| b.time > bucket) {
            if let Some(d) = self.dirty_1s.get_mut(&(id, bucket)) {
                d.high = d.high.max(t.price);
                d.low = d.low.min(t.price);
                d.volume += t.qty;
            }
            return;
        }
        let (closed, next) = apply_second(open, t);
        if let Some(prev) = closed {
            self.dirty_1s.insert((id, prev.time), prev);
            self.closed_1s.push((id, prev));
        }
        if let Some(next) = next {
            self.open_1s.insert(id, next);
            self.dirty_1s.insert((id, next.time), next);
            self.touched_1s.insert(id);
        }
    }

    /// Publish (and store, aggregate) every bar trades changed since the last tick.
    /// Publishes every trade-touched bar (and what it derives) in ONE Redis pipeline: a
    /// round trip per symbol would serialize hundreds of awaits per 100 ms tick.
    async fn publish_touched(&mut self) {
        let keys: Vec<(i32, bool)> = self.touched.drain().collect();
        let mut pipe = redis::pipe();
        for (id, is_minute) in keys {
            let Some(&(bar, _)) = self.open_bars.get(&(id, is_minute)) else {
                continue;
            };
            let Some(ticker) = self.tickers.get(&id).cloned() else {
                continue;
            };
            let interval = if is_minute { "1m" } else { "1D" };
            self.stage(&mut pipe, id, &ticker, interval, bar, false);
        }
        self.send(pipe).await;
        self.publish_1s().await;
    }

    /// Publish closed then open 1s updates; expire open bars whose second has passed.
    /// One Redis pipeline for the whole tick — sequential PUBLISH per symbol would stall
    /// the group under load (hundreds of trade-stream symbols × 10 Hz).
    async fn publish_1s(&mut self) {
        let now = now_secs();
        let expired: Vec<(i32, Bar)> = self
            .open_1s
            .iter()
            .filter(|(_, b)| b.time < now)
            .map(|(&id, &b)| (id, b))
            .collect();
        for (id, bar) in expired {
            self.open_1s.remove(&id);
            self.touched_1s.remove(&id);
            self.dirty_1s.insert((id, bar.time), bar);
            self.closed_1s.push((id, bar));
        }

        let closed: Vec<(i32, Bar)> = std::mem::take(&mut self.closed_1s);
        let ids: Vec<i32> = self.touched_1s.drain().collect();
        if closed.is_empty() && ids.is_empty() {
            return;
        }

        let mut pipe = redis::pipe();
        let mut n = 0;
        for (id, bar) in closed {
            let Some(ticker) = self.tickers.get(&id) else {
                continue;
            };
            enqueue_bar(&mut pipe, ticker, "1s", bar, true);
            n += 1;
        }
        for id in ids {
            let (Some(&bar), Some(ticker)) = (self.open_1s.get(&id), self.tickers.get(&id)) else {
                continue;
            };
            enqueue_bar(&mut pipe, ticker, "1s", bar, false);
            n += 1;
        }
        if n == 0 {
            return;
        }
        let published: redis::RedisResult<()> = pipe.query_async(&mut self.redis).await;
        if let Err(e) = published {
            tracing::warn!(error = %e, count = n, "1s redis publish failed");
        }
    }

    async fn process(
        &mut self,
        id: i32,
        ticker: &str,
        interval: &'static str,
        bar: Bar,
        closed: bool,
    ) {
        let mut pipe = redis::pipe();
        self.stage(&mut pipe, id, ticker, interval, bar, closed);
        self.send(pipe).await;
    }

    async fn send(&mut self, pipe: redis::Pipeline) {
        if pipe.is_empty() {
            return;
        }
        let published: redis::RedisResult<()> = pipe.query_async(&mut self.redis).await;
        if let Err(e) = published {
            tracing::warn!(error = %e, "redis publish failed");
        }
    }

    /// Records a source bar for the DB flush, derives the other intervals and queues the
    /// PUBLISH of all of them on `pipe`.
    fn stage(
        &mut self,
        pipe: &mut redis::Pipeline,
        id: i32,
        ticker: &str,
        interval: &'static str,
        bar: Bar,
        closed: bool,
    ) {
        let k = Kline {
            interval,
            bar,
            closed,
        };
        let is_minute = interval == "1m";
        self.dirty.insert((id, is_minute, k.bar.time), k.bar);
        let latest = self.latest.entry((id, is_minute)).or_insert(k.bar.time);
        *latest = (*latest).max(k.bar.time);

        let derived = self.agg.on_source(id, is_minute, k.bar, k.closed);
        enqueue_bar(pipe, ticker, k.interval, k.bar, k.closed);
        for u in derived {
            enqueue_bar(pipe, ticker, Derived::name(u.interval), u.bar, u.closed);
        }
    }
}

struct Kline {
    interval: &'static str,
    bar: Bar,
    closed: bool,
}

fn enqueue_bar(pipe: &mut redis::Pipeline, ticker: &str, interval: &str, bar: Bar, closed: bool) {
    let msg = BarMsg {
        op: "bar",
        ticker,
        interval,
        closed,
        bar,
    };
    pipe.cmd("PUBLISH")
        .arg(channel(ticker, interval))
        .arg(serde_json::to_string(&msg).unwrap_or_default())
        .ignore();
}

fn bar_from_trade(time: i64, t: &Trade) -> Bar {
    Bar {
        time,
        open: t.price,
        high: t.price,
        low: t.price,
        close: t.price,
        volume: t.qty,
    }
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs().cast_signed())
}

/// Advance (or update) a 1s bar from a trade. Returns `(closed_previous, new_open)`.
/// Unlike 1m/1D, the trade clock alone closes seconds — no venue kline gate.
fn apply_second(open: Option<Bar>, t: &Trade) -> (Option<Bar>, Option<Bar>) {
    let bucket = t.time_ms.div_euclid(1000);
    match open {
        None => (None, Some(bar_from_trade(bucket, t))),
        Some(bar) if bar.time == bucket => (
            None,
            Some(Bar {
                high: bar.high.max(t.price),
                low: bar.low.min(t.price),
                close: t.price,
                volume: bar.volume + t.qty,
                ..bar
            }),
        ),
        Some(bar) if bar.time < bucket => (Some(bar), Some(bar_from_trade(bucket, t))),
        Some(_) => (None, None), // late trade for an earlier second
    }
}

/// The open bar after a trade, or `None` when the trade doesn't belong to it: it is late
/// (bar closed), or in a later bar the venue hasn't closed the current one for yet.
/// `period` is the bar length in seconds (60, or 86 400 for UTC days).
fn apply_trade(bar: Bar, closed: bool, period: i64, t: &Trade) -> Option<Bar> {
    let secs = t.time_ms.div_euclid(1000);
    let bucket = secs - secs.rem_euclid(period);
    if bucket == bar.time && !closed {
        return Some(Bar {
            high: bar.high.max(t.price),
            low: bar.low.min(t.price),
            close: t.price,
            volume: bar.volume + t.qty,
            ..bar
        });
    }
    if closed && bucket == bar.time + period {
        return Some(Bar {
            time: bucket,
            open: t.price,
            high: t.price,
            low: t.price,
            close: t.price,
            volume: t.qty,
        });
    }
    None
}

/// An open kline merged with what trades added since: the venue's open, the wider range,
/// the larger volume and the trades' (newer) close.
fn merge_kline(ours: Bar, kline: Bar) -> Bar {
    Bar {
        time: kline.time,
        open: kline.open,
        high: kline.high.max(ours.high),
        low: kline.low.min(ours.low),
        close: ours.close,
        volume: kline.volume.max(ours.volume),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn bar(time: i64, open: f64, high: f64, low: f64, close: f64, volume: f64) -> Bar {
        Bar {
            time,
            open,
            high,
            low,
            close,
            volume,
        }
    }
    const fn trade(price: f64, qty: f64, time_ms: i64) -> Trade {
        Trade {
            price,
            qty,
            time_ms,
        }
    }

    #[test]
    fn trades_move_the_open_bar() {
        let b = bar(600, 10.0, 11.0, 9.0, 10.5, 5.0);
        let up = apply_trade(b, false, 60, &trade(12.0, 1.0, 630_000)).unwrap();
        assert_eq!(up, bar(600, 10.0, 12.0, 9.0, 12.0, 6.0));
        let down = apply_trade(up, false, 60, &trade(8.0, 0.5, 659_999)).unwrap();
        assert_eq!(down, bar(600, 10.0, 12.0, 8.0, 8.0, 6.5));
    }

    #[test]
    fn a_trade_starts_the_next_bar_only_after_the_venue_closed_the_last() {
        let b = bar(600, 10.0, 11.0, 9.0, 10.5, 5.0);
        // Next minute while the venue hasn't confirmed the close: wait for its kline.
        assert!(apply_trade(b, false, 60, &trade(10.6, 1.0, 660_000)).is_none());
        // Closed: the trade opens 660.
        assert_eq!(
            apply_trade(b, true, 60, &trade(10.6, 1.0, 660_500)),
            Some(bar(660, 10.6, 10.6, 10.6, 10.6, 1.0))
        );
        // Late trade for a closed bar, or two bars ahead: ignored.
        assert!(apply_trade(b, true, 60, &trade(10.6, 1.0, 610_000)).is_none());
        assert!(apply_trade(b, true, 60, &trade(10.6, 1.0, 720_000)).is_none());
        // Daily bars use UTC days.
        let day = bar(86_400, 1.0, 1.0, 1.0, 1.0, 1.0);
        assert!(
            apply_trade(day, false, 86_400, &trade(2.0, 1.0, 86_400_000 + 3_600_000)).is_some()
        );
    }

    #[test]
    fn an_open_kline_keeps_what_trades_added() {
        let ours = bar(600, 10.0, 12.0, 8.0, 11.5, 7.0);
        let kline = bar(600, 10.1, 11.0, 9.0, 10.5, 6.0); // ~2 s old
        assert_eq!(
            merge_kline(ours, kline),
            bar(600, 10.1, 12.0, 8.0, 11.5, 7.0)
        );
        // A kline with more volume or wider range (trades we missed) wins those.
        let wide = bar(600, 10.1, 13.0, 7.0, 10.5, 9.0);
        assert_eq!(
            merge_kline(ours, wide),
            bar(600, 10.1, 13.0, 7.0, 11.5, 9.0)
        );
    }

    #[test]
    fn trades_open_and_advance_1s_bars() {
        let (closed, open) = apply_second(None, &trade(100.0, 1.0, 1_000_500));
        assert!(closed.is_none());
        assert_eq!(open, Some(bar(1000, 100.0, 100.0, 100.0, 100.0, 1.0)));

        let (closed, open) = apply_second(open, &trade(101.0, 0.5, 1_000_800));
        assert!(closed.is_none());
        assert_eq!(open, Some(bar(1000, 100.0, 101.0, 100.0, 101.0, 1.5)));

        let (closed, open) = apply_second(open, &trade(99.0, 2.0, 1_001_100));
        assert_eq!(closed, Some(bar(1000, 100.0, 101.0, 100.0, 101.0, 1.5)));
        assert_eq!(open, Some(bar(1001, 99.0, 99.0, 99.0, 99.0, 2.0)));

        // Late trade for an earlier second: ignored at the pure layer.
        let (closed, open) = apply_second(open, &trade(50.0, 1.0, 1_000_200));
        assert!(closed.is_none());
        assert!(open.is_none());
    }
}
