//! Live kline streams. Symbols are split into connection groups; each group subscribes to
//! the native 1m and 1D klines of its symbols, writes them to the base tables in batches,
//! derives every other interval (`aggregate.rs`) and publishes all of them to Redis.
//! Every (re)connect triggers a gap backfill; derived intervals publish again once the
//! group's history is contiguous (backfill done) and their buckets are seeded from it.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use futures_util::StreamExt;
use redis::aio::ConnectionManager;
use serde::Serialize;
use sqlx::PgPool;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::aggregate::{Aggregator, Derived, FROM_DAY};
use crate::backfill::Backfiller;
use crate::binance::{self, Bar, LiveKline};
use crate::store::{self, Table};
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

/// Binance silently stalls sometimes; reconnect when nothing arrives for this long.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// Base-table writes are batched across symbols at this cadence.
const FLUSH_EVERY: Duration = Duration::from_secs(1);

pub struct Group {
    pub name: String,
    pub ws_base: String,
    pub pool: PgPool,
    pub redis: ConnectionManager,
    pub backfiller: Arc<Backfiller>,
    pub backfill_done: mpsc::UnboundedReceiver<u64>,
    by_symbol: HashMap<String, Instrument>,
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
        ws_base: String,
        pool: PgPool,
        redis: ConnectionManager,
        backfiller: Arc<Backfiller>,
        backfill_done: mpsc::UnboundedReceiver<u64>,
    ) -> Self {
        let by_symbol = backfiller
            .insts
            .iter()
            .map(|i| (i.symbol.clone(), i.clone()))
            .collect();
        Self {
            name,
            ws_base,
            pool,
            redis,
            backfiller,
            backfill_done,
            by_symbol,
            agg: Aggregator::default(),
            dirty: HashMap::new(),
            latest: HashMap::new(),
            generation: 0,
            contiguous: false,
        }
    }

    pub async fn run(mut self) {
        let symbols: Vec<String> = self.by_symbol.keys().cloned().collect();
        let url = binance::stream_url(&self.ws_base, &binance::kline_streams(&symbols));
        let mut backoff = Duration::from_secs(1);
        loop {
            match proxy::connect(&url).await {
                Ok(ws) => {
                    tracing::info!(group = %self.name, symbols = symbols.len(), "stream connected");
                    backoff = Duration::from_secs(1);
                    // Subscribed first, then backfilled: no gap between history and live.
                    // Updates missed while disconnected invalidate every running bucket.
                    self.agg.reset();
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
        loop {
            tokio::select! {
                msg = ws.next() => {
                    last_msg = tokio::time::Instant::now();
                    match msg {
                        Some(Ok(Message::Text(text))) => match binance::parse_ws(&text) {
                            Ok(k) => self.handle(k).await,
                            Err(e) => tracing::debug!(error = %e, "ignored message"),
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
                    if last_msg.elapsed() > IDLE_TIMEOUT {
                        anyhow::bail!("idle for {IDLE_TIMEOUT:?}");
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
        for (table, rows) in [(Table::Minute, minute), (Table::Day, day)] {
            if let Err(e) = store::upsert_bars_multi(&self.pool, table, &rows).await {
                tracing::error!(group = %self.name, error = %e, rows = rows.len(), "batch upsert failed");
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
        for (table, keys) in [(Table::Minute, minute), (Table::Day, day)] {
            match store::seeds(&self.pool, table, &keys).await {
                Ok(seeds) => {
                    for (id, iv, seed) in seeds {
                        self.agg.seed(id, iv, seed);
                    }
                }
                // The keys become pending again on their next update and retry then.
                Err(e) => tracing::error!(group = %self.name, error = %e, "seeding failed"),
            }
        }
    }

    async fn handle(&mut self, k: LiveKline) {
        let Some(inst) = self.by_symbol.get(&k.symbol) else {
            return;
        };
        let (id, ticker) = (inst.id, inst.ticker.clone());
        let is_minute = k.interval == "1m";
        self.dirty.insert((id, is_minute, k.bar.time), k.bar);
        let latest = self.latest.entry((id, is_minute)).or_insert(k.bar.time);
        *latest = (*latest).max(k.bar.time);

        let derived = self.agg.on_source(id, is_minute, k.bar, k.closed);
        let mut pipe = redis::pipe();
        let mut publish = |interval: &str, bar: Bar, closed: bool| {
            let msg = BarMsg {
                op: "bar",
                ticker: &ticker,
                interval,
                closed,
                bar,
            };
            pipe.cmd("PUBLISH")
                .arg(channel(&ticker, interval))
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
