//! Live kline streams. Symbols are split into connection groups; each group subscribes to
//! the native 1m and 1D klines of its symbols, writes them to the base tables in batches,
//! derives every other interval (`aggregate.rs`) and publishes all of them to Redis.
//! Every (re)connect triggers a gap backfill; derived intervals publish again once the
//! group's history is contiguous (backfill done) and their buckets are seeded from it.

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
use crate::venue::{Venue, WsMsg};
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
        let by_symbol = backfiller
            .insts
            .iter()
            .map(|i| (i.native.clone(), i.clone()))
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
        }
    }

    pub async fn run(mut self) {
        let symbols: Vec<String> = self.by_symbol.keys().cloned().collect();
        let url = self.venue.ws_url(&symbols);
        let subscribe = self.venue.subscribe_messages(&symbols);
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
        if self.dirty.is_empty() {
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
        let prev_time = self.open_bars.get(&(id, is_minute)).map(|(b, _)| b.time);
        if prev_time.is_some_and(|t| bar.time < t) {
            return; // stale
        }
        self.open_bars.insert((id, is_minute), (bar, closed));
        self.process(id, &ticker, interval, bar, closed).await;
    }

    async fn process(
        &mut self,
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
        let mut pipe = redis::pipe();
        let mut publish = |interval: &str, bar: Bar, closed: bool| {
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
        };
        publish(k.interval, k.bar, k.closed);
        for u in derived {
            publish(Derived::name(u.interval), u.bar, u.closed);
        }
        let published: redis::RedisResult<()> = pipe.query_async(&mut self.redis).await;
        if let Err(e) = published {
            tracing::warn!(error = %e, "redis publish failed");
        }
    }
}

struct Kline {
    interval: &'static str,
    bar: Bar,
    closed: bool,
}
