//! Live kline streams. Symbols are split into connection groups; each group subscribes to
//! the native 1m and 1D klines of its symbols, writes them to the base tables in batches,
//! derives every other interval (`aggregate.rs`) and publishes all of them to Redis.
//! Every (re)connect triggers a gap backfill; a symbol's derived intervals publish again once
//! its history is contiguous and their buckets are seeded from it.
//!
//! Where trades share the kline socket the group also follows the venue's trade stream: trades move
//! the open 1m/1D bar between kline pushes (Binance spot klines come every ~2 s), and the
//! changed bars are published every [`PUBLISH_EVERY`]. Klines stay authoritative: a closed
//! kline replaces the bar; an open one is merged (extremes, volume, the trades' newer close).
//! A trade starts the next bar only once the venue has closed the previous one.
//!
//! Those same trades also build native 1-second bars (`seconds.rs`). Venues whose trades are
//! not on the kline socket get them from a connection of their own (`trades.rs`).

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use sqlx::PgPool;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::aggregate::{Aggregator, Derived};
use crate::backfill::{Backfiller, Progress};
use crate::binance::{Bar, Rest};
use crate::listed::{self, LiveEvent};
use crate::outage::{Outage, Publisher};
use crate::seconds::Seconds;
use crate::store::{self, Table, Version};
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
pub const FLUSH_EVERY: Duration = Duration::from_secs(1);
/// Running bars change with every trade; the database only needs them now and then (Redis
/// has every update). Writing them each second rewrote thousands of rows a second.
const FLUSH_RUNNING_EVERY: Duration = Duration::from_secs(5);
/// Trade-driven bar updates are coalesced and published at this cadence (per symbol, the
/// latest state: highs and lows in between are kept in the bar).
pub const PUBLISH_EVERY: Duration = Duration::from_millis(100);
/// Client keepalive cadence for venues that need one (Bybit, OKX drop idle sockets).
pub const HEARTBEAT_EVERY: Duration = Duration::from_secs(20);

/// Reconnect a stream that sends nothing for this long: servers answer the pings sent every 20 s
/// (or push constantly, like Binance), so it is dead.
pub const IDLE: Duration = Duration::from_secs(60);

/// How often finished bars are fetched again where pushes leave them incomplete (`LBank`).
const SETTLE_EVERY: Duration = Duration::from_secs(600);

/// How often bars built from quotes pick up what files or charts changed in the DB.
const QUOTE_REFRESH: Duration = Duration::from_secs(600);

/// A quote-built minute closes with the next one's first quote, or after this long (seconds)
/// when none comes: the session's last bar. Some exchanges report up to 20 minutes late.
const CLOSE_AFTER: i64 = 25 * 60;

pub struct Group {
    pub name: String,
    pub venue: Venue,
    pub pool: PgPool,
    pub redis: Publisher,
    pub rest: Arc<Rest>,
    pub backfiller: Arc<Backfiller>,
    pub backfill: mpsc::UnboundedReceiver<Progress>,
    /// Instruments by the venue's symbol spelling.
    by_symbol: HashMap<String, Instrument>,
    /// Newest bar per (symbol, `is_minute`) and whether its close was published: venues
    /// without a "closed" flag get one when the next bar starts.
    open_bars: HashMap<(i32, bool), (Bar, bool)>,
    agg: Aggregator,
    /// Unwritten base bars, keyed by (symbol, time): a closed bar and the next one's first
    /// update can both be pending.
    dirty: HashMap<(i32, bool, i64), (Bar, Version)>,
    /// Newest source bar time seen per (symbol, `is_minute`): the seed boundary.
    latest: HashMap<(i32, bool), i64>,
    /// Backfill trigger of the current connection.
    generation: u64,
    /// (symbol, `is_minute`) whose stored history reaches this connection's first bars:
    /// larger bars can be seeded from it.
    ready: HashSet<(i32, bool)>,
    /// Those a finished pass could not fetch, seeded from what is there.
    unfetched: HashSet<(i32, bool)>,
    database: Outage,
    /// Symbols whose trade stream is followed.
    trade_natives: Vec<String>,
    /// Tickers by instrument id (publishing trade-driven updates).
    tickers: HashMap<i32, String>,
    /// Open bars (by start time) that trades have moved since the last kline.
    traded: HashMap<(i32, bool), i64>,
    /// Bars changed by trades and not yet published.
    touched: HashSet<(i32, bool)>,
    /// 1s bars of the trade-stream symbols.
    seconds: Seconds,
    /// Newest quote per symbol (Dukascopy and the listed markets).
    quoted: HashMap<i32, Trade>,
    /// Polled venues: start (unix seconds) of the next poll per (symbol, `is_minute`), so
    /// failed or slow polls leave no hole.
    polled: HashMap<(i32, bool), i64>,
    running_flushed: tokio::time::Instant,
}

impl Group {
    pub fn new(
        name: String,
        venue: Venue,
        pool: PgPool,
        redis: Publisher,
        rest: Arc<Rest>,
        backfiller: Arc<Backfiller>,
        backfill: mpsc::UnboundedReceiver<Progress>,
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
            rest,
            backfiller,
            backfill,
            by_symbol,
            open_bars: HashMap::new(),
            agg: Aggregator::default(),
            dirty: HashMap::new(),
            latest: HashMap::new(),
            generation: 0,
            ready: HashSet::new(),
            unfetched: HashSet::new(),
            database: Outage::database(),
            trade_natives,
            tickers,
            traded: HashMap::new(),
            touched: HashSet::new(),
            seconds: Seconds::default(),
            quoted: HashMap::new(),
            polled: HashMap::new(),
            running_flushed: tokio::time::Instant::now(),
        }
    }

    pub async fn run(mut self) {
        if matches!(self.venue, Venue::Dukascopy | Venue::Yahoo) {
            self.follow_quotes().await;
            return;
        }
        if self.venue.polls_rest() {
            self.poll_rest().await;
            return;
        }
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
                    let connected = tokio::time::Instant::now();
                    // Subscribed first, then backfilled: no gap between history and live.
                    // Updates missed while disconnected invalidate every running bucket.
                    self.agg.reset();
                    // Bars from before the disconnect are stale: never publish them as closes.
                    self.open_bars.clear();
                    // A seed must reach up to the first bar of this connection.
                    self.latest.clear();
                    self.traded.clear();
                    self.touched.clear();
                    self.seconds.reset();
                    self.ready.clear();
                    self.unfetched.clear();
                    self.generation = self.backfiller.trigger();
                    if let Err(e) = self.consume(ws).await {
                        tracing::warn!(group = %self.name, error = %e, "stream ended");
                    }
                    // Only a connection that lived a while was healthy: a server that accepts
                    // and drops must not get a reconnect and a backfill every second.
                    if connected.elapsed() > Duration::from_secs(60) {
                        backoff = Duration::from_secs(1);
                    }
                }
                Err(e) => tracing::error!(group = %self.name, error = %e, "stream connect failed"),
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(60));
        }
    }

    /// Live bars built from quotes. Dukascopy: a spot quote feed (`quotes.rs`); its own files
    /// arrive after each hour and replace them in the DB (`dukascopy::run_seconds`). Listed
    /// markets: a quote stream and the venue's charts (`listed.rs`).
    async fn follow_quotes(&mut self) {
        let (tx, mut rx) = mpsc::channel(1024);
        // Dropped (and so aborted) with this group.
        let mut feed = tokio::task::JoinSet::new();
        if self.venue == Venue::Yahoo {
            let natives = self.by_symbol.keys().cloned().collect();
            feed.spawn(listed::run(tx, self.rest.clone(), natives));
        } else {
            feed.spawn(crate::quotes::run(tx, &crate::quotes::SPOT_PAIRS));
        }
        self.generation = self.backfiller.trigger();
        // Both hosts are slow or paced: a backfill pass can take many minutes.
        // Larger live bars start from what is stored, and every refresh corrects them.
        self.ready = self.sources();
        let mut flush = tokio::time::interval(FLUSH_EVERY);
        let mut publish = tokio::time::interval(PUBLISH_EVERY);
        publish.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut refresh = tokio::time::interval(QUOTE_REFRESH);
        refresh.tick().await;
        loop {
            tokio::select! {
                event = rx.recv() => match event {
                    Some(LiveEvent::Quote { native, quote }) => self.on_quote(&native, &quote).await,
                    Some(LiveEvent::Bars { native, minute, bars }) => {
                        self.on_chart(&native, minute, &bars).await;
                    }
                    None => {
                        tracing::error!(group = %self.name, "quote feed ended");
                        return;
                    }
                },
                _ = publish.tick(), if self.needs_publish() => self.publish_touched().await,
                Some(progress) = self.backfill.recv() => {
                    if matches!(progress, Progress::Done { .. }) {
                        self.reload_from_db().await;
                    }
                }
                _ = refresh.tick() => self.reload_from_db().await,
                _ = flush.tick() => {
                    self.flush().await;
                    self.seed_pending().await;
                    self.close_quiet().await;
                }
            }
        }
    }

    /// Dukascopy's files (or Yahoo's charts) may have rewritten stored bars: start running bars over from them.
    async fn reload_from_db(&mut self) {
        self.flush().await;
        let open: Vec<_> = self.open_bars.iter().map(|(&k, &v)| (k, v)).collect();
        for (key, (bar, closed)) in open {
            if let Some(stored) = self.stored_bar(key, bar.time).await {
                self.open_bars
                    .insert(key, (merge_kline(bar, stored), closed));
            }
        }
        self.agg.reset();
    }

    /// The running bar as stored: the 1m row, or the day so far. Dukascopy's day is made of
    /// its 1m rows; listed markets have daily bars, and a day that isn't the UTC one.
    async fn stored_bar(&self, (id, is_minute): (i32, bool), time: i64) -> Option<Bar> {
        let stored = if self.venue == Venue::Yahoo {
            let table = if is_minute { Table::Minute } else { Table::Day };
            store::bar_at(&self.pool, table, id, time).await
        } else {
            let period = if is_minute { 60 } else { 86_400 };
            store::minutes_as_bar(&self.pool, id, time, time + period).await
        };
        match stored {
            Ok(bar) => bar,
            Err(e) => {
                tracing::warn!(group = %self.name, error = %e, "stored bar lookup failed");
                None
            }
        }
    }

    /// A quote moves the running 1s, 1m and 1D bars and opens the next ones.
    async fn on_quote(&mut self, native: &str, q: &Trade) {
        let Some(inst) = self.by_symbol.get(native) else {
            return;
        };
        let (id, ticker) = (inst.id, inst.ticker.clone());
        let secs = q.time_ms.div_euclid(1000);
        let day = if self.venue == Venue::Yahoo {
            listed::session_day(native, secs)
        } else {
            secs - secs.rem_euclid(86_400)
        };
        let minute = secs - secs.rem_euclid(60);
        for (interval, is_minute, bucket) in [("1m", true, minute), ("1D", false, day)] {
            let key = (id, is_minute);
            let running = match self.open_bars.get(&key).copied() {
                Some((bar, _)) if bar.time > bucket => continue,
                Some((bar, _)) if bar.time == bucket => Some(bar),
                Some((bar, closed)) => {
                    if !closed {
                        self.process(id, &ticker, interval, bar, true).await;
                    }
                    None
                }
                // First quote since the start: the bar may be partly stored already.
                None => self.stored_bar(key, bucket).await,
            };
            let next = quoted_bar(running, bucket, q);
            self.open_bars.insert(key, (next, false));
            self.touched.insert(key);
        }
        if let Some(open) = second_open(self.quoted.insert(id, *q), q) {
            self.seconds.apply(id, &open);
        }
        self.seconds.apply(id, q);
    }

    /// The venue's own newest bars: they complete what quotes sampled, and are the only live
    /// source of markets the quote stream leaves out.
    async fn on_chart(&mut self, native: &str, is_minute: bool, bars: &[Bar]) {
        let Some(inst) = self.by_symbol.get(native) else {
            return;
        };
        let (id, ticker) = (inst.id, inst.ticker.clone());
        let interval = if is_minute { "1m" } else { "1D" };
        let key = (id, is_minute);
        // A recent quote is newer than the chart; an old one (stream down) must not outlive it.
        let quoted = self
            .quoted
            .get(&id)
            .is_some_and(|q| now_secs() - q.time_ms / 1000 < 60);
        for &bar in bars {
            match self.open_bars.get(&key).copied() {
                // Finished: history only, clients never go back.
                Some((running, _)) if bar.time < running.time => {
                    // Minutes since it ended: the chart has caught up with the quotes.
                    let version = if now_secs() - bar.time > 240 {
                        Version::Settled
                    } else {
                        Version::Open
                    };
                    self.mark_dirty(id, is_minute, bar, version);
                }
                Some((running, _)) if bar.time == running.time => {
                    let merged = if quoted {
                        merge_kline(running, bar)
                    } else {
                        bar
                    };
                    if merged != running {
                        self.open_bars.insert(key, (merged, false));
                        self.process(id, &ticker, interval, merged, false).await;
                    }
                }
                running => {
                    if let Some((prev, false)) = running {
                        self.process(id, &ticker, interval, prev, true).await;
                    }
                    self.open_bars.insert(key, (bar, false));
                    self.process(id, &ticker, interval, bar, false).await;
                }
            }
        }
    }

    /// Closes what ended without a close from the venue or a next bar, of every interval: in a
    /// quiet market that can take hours, and script alerts run when a bar closes.
    async fn close_quiet(&mut self) {
        let now = now_secs();
        let grace = self.close_grace();
        let quotes = matches!(self.venue, Venue::Dukascopy | Venue::Yahoo);
        let quiet: Vec<((i32, bool), Bar)> = self
            .open_bars
            .iter()
            .filter(|((_, is_minute), (bar, closed))| {
                // Other venues say when a bar is final.
                let inferred = if quotes {
                    *is_minute
                } else {
                    self.venue.infers_closes()
                };
                let period = if *is_minute { 60 } else { 86_400 };
                inferred && !closed && now - bar.time > period + grace
            })
            .map(|(&key, &(bar, _))| (key, bar))
            .collect();
        let mut pipe = redis::pipe();
        for ((id, is_minute), bar) in quiet {
            self.open_bars.insert((id, is_minute), (bar, true));
            if let Some(ticker) = self.tickers.get(&id).cloned() {
                let interval = if is_minute { "1m" } else { "1D" };
                self.stage(&mut pipe, id, &ticker, interval, bar, true);
            }
        }
        for (id, u) in self.agg.close_due(now, grace) {
            if let Some(ticker) = self.tickers.get(&id) {
                enqueue_bar(&mut pipe, ticker, u.interval.name(), u.bar, true);
            }
        }
        self.redis.send(&pipe).await;
    }

    /// Seconds after a bar's end in which its last update can still come.
    fn close_grace(&self) -> i64 {
        match self.venue {
            Venue::Dukascopy | Venue::Yahoo => CLOSE_AFTER,
            v if v.polls_rest() => 120,
            _ => 15,
        }
    }

    /// Every (symbol, `is_minute`) of the group.
    fn sources(&self) -> HashSet<(i32, bool)> {
        self.tickers
            .keys()
            .flat_map(|&id| [(id, true), (id, false)])
            .collect()
    }

    /// Larger bars start from stored history as soon as their own symbol's is complete.
    fn on_backfill(&mut self, progress: Progress) {
        match progress {
            Progress::Ready {
                covers,
                id,
                is_minute,
            } => {
                // The pass rewrote bars its buckets may already include: start those over.
                if covers >= self.generation && self.ready.insert((id, is_minute)) {
                    self.agg.reset_source(id, is_minute);
                }
            }
            Progress::Done { covers } => {
                if covers >= self.generation && self.ready != self.sources() {
                    // Not fetched (the venue refuses, or the symbol is gone): what is stored
                    // has to do until a later try succeeds.
                    for key in self.sources() {
                        if !self.ready.contains(&key) && self.unfetched.insert(key) {
                            self.agg.reset_source(key.0, key.1);
                        }
                    }
                }
            }
        }
    }

    /// Poll the latest 1m (and, less often, 1D) bars for venues with no kline stream.
    async fn poll_rest(&mut self) {
        tracing::info!(
            group = %self.name,
            venue = self.venue.key(),
            symbols = self.by_symbol.len(),
            "polling live bars"
        );
        self.agg.reset();
        self.open_bars.clear();
        self.ready.clear();
        self.generation = self.backfiller.trigger();
        let natives: Vec<String> = self.by_symbol.keys().cloned().collect();
        let mut cycle = 0u32;
        loop {
            let now = now_secs();
            let refresh_day = cycle.is_multiple_of(5);
            for native in &natives {
                self.poll_table(native, Table::Minute, "1m", 60, now).await;
                if refresh_day {
                    self.poll_table(native, Table::Day, "1D", 86_400, now).await;
                }
            }
            cycle = cycle.wrapping_add(1);
            while let Ok(progress) = self.backfill.try_recv() {
                self.on_backfill(progress);
            }
            self.flush().await;
            self.seed_pending().await;
            self.close_quiet().await;
            tokio::time::sleep(self.venue.poll_every()).await;
        }
    }

    async fn poll_table(
        &mut self,
        native: &str,
        table: Table,
        interval: &'static str,
        step: i64,
        now: i64,
    ) {
        let Some(key) = self
            .by_symbol
            .get(native)
            .map(|i| (i.id, matches!(table, Table::Minute)))
        else {
            return;
        };
        let recent = now - 3 * step;
        let start = self
            .polled
            .get(&key)
            .map_or(recent, |&t| t.min(recent))
            .max(0)
            * 1000;
        match self.venue.klines(&self.rest, native, table, start).await {
            Ok((bars, next)) => {
                // A long outage takes several pages: one per poll.
                let caught_up = next.is_none_or(|n| n / 1000 >= now);
                let last = bars.last().map_or(now, |b| b.time);
                self.polled
                    .insert(key, if caught_up { now - step } else { last });
                for bar in bars {
                    let closed = now >= bar.time + step;
                    // Late trades still change a finished bar for a few seconds, and an
                    // outage can have skipped it: history takes the newest version.
                    if closed
                        && self
                            .open_bars
                            .get(&key)
                            .is_some_and(|(running, _)| bar.time < running.time)
                    {
                        self.mark_dirty(key.0, key.1, bar, Version::Settled);
                        continue;
                    }
                    self.handle(native, interval, bar, closed).await;
                }
            }
            Err(e) => {
                self.polled.entry(key).or_insert(recent);
                tracing::warn!(group = %self.name, native, error = %e, "live poll failed; the next one covers it");
            }
        }
    }

    async fn consume(&mut self, mut ws: proxy::Ws) -> Result<()> {
        let mut tick = tokio::time::interval(FLUSH_EVERY);
        let mut publish_tick = tokio::time::interval(PUBLISH_EVERY);
        publish_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut last_msg = tokio::time::Instant::now();
        let mut last_beat = tokio::time::Instant::now();
        let mut settled = tokio::time::Instant::now();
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
                _ = publish_tick.tick(), if self.needs_publish() => {
                    self.publish_touched().await;
                }
                Some(progress) = self.backfill.recv() => self.on_backfill(progress),
                _ = tick.tick() => {
                    // Binance silently stalls sometimes: reconnect when nothing arrives.
                    if last_msg.elapsed() > IDLE {
                        anyhow::bail!("idle for {IDLE:?}");
                    }
                    if let Some(beat) = self.venue.heartbeat()
                        && last_beat.elapsed() >= HEARTBEAT_EVERY
                    {
                        last_beat = tokio::time::Instant::now();
                        ws.send(Message::Text(beat.into())).await?;
                    }
                    if self.venue.infers_closes() && settled.elapsed() > SETTLE_EVERY {
                        settled = tokio::time::Instant::now();
                        // Not a new generation: the larger bars carry on meanwhile.
                        self.backfiller.trigger();
                    }
                    self.flush().await;
                    self.seed_pending().await;
                    self.close_quiet().await;
                }
            }
        }
    }

    async fn flush(&mut self) {
        self.seconds.flush(&self.pool, &self.name).await;
        if self.dirty.is_empty() || !self.database.over() {
            return;
        }
        let all = self.running_flushed.elapsed() >= FLUSH_RUNNING_EVERY;
        if all {
            self.running_flushed = tokio::time::Instant::now();
        }
        let mut batches: HashMap<(bool, bool), Vec<(i32, Bar)>> = HashMap::new();
        // Finished bars go out every time: seeds read them back.
        let latest = &self.latest;
        for ((id, is_minute, _), (bar, version)) in
            self.dirty
                .extract_if(|(id, is_minute, time), (_, version)| {
                    all || *version == Version::Settled
                        || latest.get(&(*id, *is_minute)).is_none_or(|t| time < t)
                })
        {
            batches
                .entry((is_minute, version == Version::Settled))
                .or_default()
                .push((id, bar));
        }
        for ((is_minute, settled), mut rows) in batches {
            let table = if is_minute { Table::Minute } else { Table::Day };
            let version = if settled {
                Version::Settled
            } else {
                Version::Open
            };
            // Key order, like the backfill's per-symbol time-ordered writes: concurrent
            // upserts then lock rows in the same order instead of deadlocking.
            rows.sort_by_key(|(id, b)| (*id, b.time));
            // One failure is enough to wait for: the other batches would only block longer.
            let written = if self.database.over() {
                let r = store::upsert_bars_multi(&self.pool, table, &rows, version).await;
                self.database.record(r.is_ok());
                r
            } else {
                Err(anyhow::anyhow!("database not answering"))
            };
            if let Err(e) = written {
                tracing::warn!(group = %self.name, error = %e, rows = rows.len(), "batch upsert failed; retrying next flush");
                // Keep the rows unless a newer update for the same bar arrived meanwhile.
                for (id, bar) in rows {
                    self.dirty
                        .entry((id, is_minute, bar.time))
                        .or_insert((bar, version));
                }
            }
        }
    }

    /// Seed every bucket that saw an update without one. Base bars are flushed first, so
    /// the seed sees every closed source bar before the boundary.
    async fn seed_pending(&mut self) {
        if !self.database.over() {
            return;
        }
        let pending = self
            .agg
            .take_pending(|key| self.ready.contains(&key) || self.unfetched.contains(&key));
        if pending.is_empty() {
            return;
        }
        let (mut minute, mut day) = (Vec::new(), Vec::new());
        for (id, iv) in pending {
            let is_minute = iv.from_minute();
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
                Err(e) => {
                    self.database.record(false);
                    tracing::error!(group = %self.name, error = %e, "seeding failed");
                    break;
                }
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
                open_kline(ours, bar)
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
        if closed {
            // The venue's own final bar, unlike closes inferred from the next one.
            self.mark_dirty(id, is_minute, bar, Version::Settled);
        }
    }

    /// Queues a bar for the next flush; a snapshot never displaces a settled one.
    fn mark_dirty(&mut self, id: i32, is_minute: bool, bar: Bar, version: Version) {
        let slot = self
            .dirty
            .entry((id, is_minute, bar.time))
            .or_insert((bar, version));
        if version == Version::Settled || slot.1 == Version::Open {
            *slot = (bar, version);
        }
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
            self.seconds.apply(id, t);
        }
    }

    /// 1s bars must publish even when the 1m/1D kline has not moved (minute boundary,
    /// or the first trades before a kline arrives).
    fn needs_publish(&self) -> bool {
        !self.touched.is_empty() || self.seconds.needs_publish()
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
        self.redis.send(&pipe).await;
        self.seconds.publish(&mut self.redis, &self.tickers).await;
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
        self.redis.send(&pipe).await;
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
        self.mark_dirty(id, is_minute, k.bar, Version::Open);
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

pub fn enqueue_bar(
    pipe: &mut redis::Pipeline,
    ticker: &str,
    interval: &str,
    bar: Bar,
    closed: bool,
) {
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

/// The feed is sampled about once a second, so one second holds one quote and would draw as a
/// dash. A new second therefore opens at the quote before it, unless that one is old.
fn second_open(prev: Option<Trade>, q: &Trade) -> Option<Trade> {
    let prev = prev?;
    let second = q.time_ms.div_euclid(1000) * 1000;
    (prev.time_ms < second && q.time_ms - prev.time_ms <= 5_000).then_some(Trade {
        time_ms: second,
        ..prev
    })
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs().cast_signed())
}

/// The bar of `bucket` after a quote in it.
fn quoted_bar(running: Option<Bar>, bucket: i64, q: &Trade) -> Bar {
    let bar = running.unwrap_or(Bar {
        time: bucket,
        open: q.price,
        high: q.price,
        low: q.price,
        close: q.price,
        volume: 0.0,
    });
    Bar {
        high: bar.high.max(q.price),
        low: bar.low.min(q.price),
        close: q.price,
        volume: bar.volume + q.qty,
        ..bar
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

/// The running bar after an open kline. Its volume already counts the trades up to its push:
/// keeping ours, with those trades added on top, would inflate the bar push after push.
fn open_kline(ours: Bar, kline: Bar) -> Bar {
    Bar {
        volume: kline.volume,
        ..merge_kline(ours, kline)
    }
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
    fn quotes_start_and_extend_the_bar_of_their_bucket() {
        let q = |price, qty| Trade {
            price,
            qty,
            time_ms: 0,
        };
        let first = quoted_bar(None, 60, &q(10.0, 5.0));
        assert!((first.open - 10.0).abs() < 1e-9 && first.time == 60);
        let next = quoted_bar(Some(first), 60, &q(9.0, 2.0));
        assert!((next.open - 10.0).abs() < 1e-9 && (next.low - 9.0).abs() < 1e-9);
        assert!((next.close - 9.0).abs() < 1e-9 && (next.volume - 7.0).abs() < 1e-9);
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
    fn a_quoted_second_opens_at_the_previous_quote() {
        let q = trade(101.0, 0.0, 10_400);
        let open = second_open(Some(trade(100.0, 0.0, 9_200)), &q).unwrap();
        assert_eq!((open.price, open.time_ms), (100.0, 10_000));
        assert!(second_open(Some(trade(100.0, 0.0, 10_100)), &q).is_none()); // same second
        assert!(second_open(Some(trade(100.0, 0.0, 1_000)), &q).is_none()); // old
        assert!(second_open(None, &q).is_none());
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
    fn klines_reset_the_volume_trades_were_counted_into_twice() {
        // The kline at 6.0 already includes a 1.0 trade that arrives after it.
        let kline = bar(600, 10.0, 11.0, 9.0, 10.5, 6.0);
        let counted_twice = apply_trade(kline, false, 60, &trade(10.6, 1.0, 630_000)).unwrap();
        assert!((counted_twice.volume - 7.0).abs() < 1e-9);
        let next = open_kline(counted_twice, kline);
        assert!((next.volume - 6.0).abs() < 1e-9);
        assert!((next.close - 10.6).abs() < 1e-9); // still the newer price
    }
}
