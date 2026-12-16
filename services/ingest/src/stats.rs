//! 24h market statistics for every tracked symbol, from one all-market stream
//! (`!miniTicker@arr`, changed symbols only, every second), written in batches to
//! `market.symbol_stats` for the screener, heatmap and symbol pages.

use std::collections::HashMap;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use sqlx::PgPool;
use tokio_tungstenite::tungstenite::Message;

use crate::live::HEARTBEAT_EVERY;
use crate::proxy;
use crate::store;
use crate::universe::{self, Stats};
use crate::venue::{Funding, Venue, int, num};

const FLUSH_EVERY: Duration = Duration::from_secs(5);
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

pub struct StatsFeed {
    pub ws_base: String,
    pub pool: PgPool,
    /// Exchange symbol → symbol id, tracked symbols only.
    pub ids: HashMap<String, i32>,
}

impl StatsFeed {
    pub async fn run(self) {
        let url = format!("{}/stream?streams=!miniTicker@arr", self.ws_base);
        let mut backoff = Duration::from_secs(1);
        loop {
            match proxy::connect(&url).await {
                Ok(ws) => {
                    tracing::info!("stats stream connected");
                    backoff = Duration::from_secs(1);
                    if let Err(e) = self.consume(ws).await {
                        tracing::warn!(error = %e, "stats stream ended");
                    }
                }
                Err(e) => tracing::error!(error = %e, "stats stream connect failed"),
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(60));
        }
    }

    async fn consume(&self, mut ws: proxy::Ws) -> anyhow::Result<()> {
        let mut pending: HashMap<i32, Stats> = HashMap::new();
        let mut tick = tokio::time::interval(FLUSH_EVERY);
        let mut last_msg = tokio::time::Instant::now();
        loop {
            tokio::select! {
                msg = ws.next() => {
                    last_msg = tokio::time::Instant::now();
                    match msg {
                        Some(Ok(Message::Text(text))) => match universe::parse_mini_tickers(&text) {
                            Ok(rows) => {
                                for (sym, s) in rows {
                                    if let Some(&id) = self.ids.get(&sym) {
                                        pending.insert(id, s);
                                    }
                                }
                            }
                            Err(e) => tracing::debug!(error = %e, "ignored stats message"),
                        },
                        Some(Ok(Message::Close(frame))) => anyhow::bail!("closed by server: {frame:?}"),
                        Some(Ok(_)) => {}
                        Some(Err(e)) => return Err(e.into()),
                        None => anyhow::bail!("stream ended"),
                    }
                }
                _ = tick.tick() => {
                    if last_msg.elapsed() > IDLE_TIMEOUT {
                        anyhow::bail!("idle for {IDLE_TIMEOUT:?}");
                    }
                    let rows: Vec<(i32, Stats)> = pending.drain().collect();
                    if let Err(e) = store::upsert_stats(&self.pool, &rows).await {
                        tracing::error!(error = %e, "stats upsert failed");
                    }
                }
            }
        }
    }
}

/// 24h statistics by polling the venue's all-tickers endpoint (venues without an
/// all-market stream).
pub struct PolledStats {
    pub venue: Venue,
    pub rest: std::sync::Arc<crate::binance::Rest>,
    pub pool: PgPool,
    /// Our symbol → symbol id, tracked symbols only.
    pub ids: HashMap<String, i32>,
}

/// 24h statistics from stored 1m bars (Dukascopy has no ticker endpoint).
pub async fn run_stored(pool: PgPool, ids: Vec<i32>) {
    let mut every = tokio::time::interval(FLUSH_EVERY);
    loop {
        every.tick().await;
        let saved = match store::stats_from_minutes(&pool, &ids).await {
            Ok(rows) => store::upsert_stats(&pool, &rows).await,
            Err(e) => Err(e),
        };
        if let Err(e) = saved {
            tracing::warn!(error = %e, "stats from stored bars failed");
        }
    }
}

/// 24h statistics and funding over the venue's public ticker streams: Binance perpetuals and
/// Bybit. Their REST endpoints refuse some locations, and streams are fresher anyway.
pub struct TickerStream {
    pub venue: Venue,
    pub pool: PgPool,
    /// Our symbol → symbol id, tracked symbols only.
    pub ids: HashMap<String, i32>,
    pub natives: Vec<String>,
}

#[derive(Default)]
struct Tickers {
    /// Bybit sends a snapshot, then only the fields that changed.
    merged: HashMap<String, serde_json::Map<String, Value>>,
    stats: HashMap<String, Stats>,
    funding: HashMap<String, Funding>,
}

impl Tickers {
    fn apply(&mut self, venue: Venue, text: &str) {
        let Ok(v) = serde_json::from_str::<Value>(text) else {
            return;
        };
        match v["stream"].as_str() {
            Some("!miniTicker@arr") => {
                if let Ok(rows) = universe::parse_mini_tickers(text) {
                    self.stats
                        .extend(rows.into_iter().map(|(s, st)| (s + ".P", st)));
                }
                return;
            }
            Some("!markPrice@arr") => {
                for r in v["data"].as_array().into_iter().flatten() {
                    if let (Some(sym), Some(rate)) = (r["s"].as_str(), num(&r["r"])) {
                        let next_ms = int(&r["T"]).filter(|&t| t > 0);
                        self.funding
                            .insert(format!("{sym}.P"), Funding { rate, next_ms });
                    }
                }
                return;
            }
            _ => {}
        }
        let Some(native) = v["topic"].as_str().and_then(|t| t.strip_prefix("tickers.")) else {
            return;
        };
        let Some(fields) = v["data"].as_object() else {
            return;
        };
        let row = self.merged.entry(native.to_owned()).or_default();
        if v["type"] == "snapshot" {
            row.clear();
        }
        row.extend(fields.clone());
        let row = Value::Object(row.clone());
        self.stats.extend(venue.ticker_row(&row));
        if venue.is_perp() {
            self.funding.extend(venue.funding_row(&row));
        }
    }
}

impl TickerStream {
    /// Venues whose stats come from here instead of [`PolledStats`].
    pub fn serves(venue: Venue) -> bool {
        matches!(venue, Venue::BinancePerp | Venue::Bybit | Venue::BybitPerp)
    }

    pub async fn run(self) {
        let url = if self.venue == Venue::BinancePerp {
            format!(
                "{}/stream?streams=!miniTicker@arr/!markPrice@arr",
                self.venue.ws_base()
            )
        } else {
            self.venue.ws_base()
        };
        let mut backoff = Duration::from_secs(1);
        loop {
            let started = tokio::time::Instant::now();
            if let Err(e) = self.consume(&url).await {
                tracing::warn!(venue = self.venue.key(), error = %e, "ticker stream ended");
            }
            if started.elapsed() > IDLE_TIMEOUT {
                backoff = Duration::from_secs(1);
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(60));
        }
    }

    async fn consume(&self, url: &str) -> anyhow::Result<()> {
        let mut ws = proxy::connect(url).await?;
        if self.venue != Venue::BinancePerp {
            for c in self.natives.chunks(10) {
                let args: Vec<String> = c.iter().map(|s| format!("\"tickers.{s}\"")).collect();
                let m = format!(r#"{{"op":"subscribe","args":[{}]}}"#, args.join(","));
                ws.send(Message::Text(m.into())).await?;
            }
        }
        tracing::info!(venue = self.venue.key(), "ticker stream connected");
        let mut tickers = Tickers::default();
        let mut flush = tokio::time::interval(FLUSH_EVERY);
        let mut beat = tokio::time::interval(HEARTBEAT_EVERY);
        let mut last_msg = tokio::time::Instant::now();
        loop {
            tokio::select! {
                msg = ws.next() => {
                    last_msg = tokio::time::Instant::now();
                    match msg {
                        Some(Ok(Message::Text(text))) => tickers.apply(self.venue, &text),
                        Some(Ok(Message::Close(frame))) => anyhow::bail!("closed by server: {frame:?}"),
                        Some(Ok(_)) => {}
                        Some(Err(e)) => return Err(e.into()),
                        None => anyhow::bail!("stream ended"),
                    }
                }
                _ = beat.tick() => {
                    if let Some(m) = self.venue.heartbeat() {
                        ws.send(Message::Text(m.into())).await?;
                    }
                }
                _ = flush.tick() => {
                    if last_msg.elapsed() > IDLE_TIMEOUT {
                        anyhow::bail!("idle for {IDLE_TIMEOUT:?}");
                    }
                    let stats: Vec<_> = tickers.stats.drain()
                        .filter_map(|(s, v)| self.ids.get(&s).map(|&id| (id, v))).collect();
                    let funding: Vec<_> = tickers.funding.drain()
                        .filter_map(|(s, v)| self.ids.get(&s).map(|&id| (id, v))).collect();
                    if let Err(e) = store::upsert_stats(&self.pool, &stats).await {
                        tracing::error!(venue = self.venue.key(), error = %e, "stats upsert failed");
                    }
                    if let Err(e) = store::update_funding(&self.pool, &funding).await {
                        tracing::error!(venue = self.venue.key(), error = %e, "funding update failed");
                    }
                }
            }
        }
    }
}

const POLL_EVERY: Duration = Duration::from_secs(15);

impl PolledStats {
    pub async fn run(self) {
        let period = if self.venue == Venue::Yahoo {
            // Each listed symbol is its own chart request.
            Duration::from_secs(60)
        } else {
            POLL_EVERY
        };
        let mut every = tokio::time::interval(period);
        loop {
            every.tick().await;
            match self.venue.tickers(&self.rest).await {
                Ok(rows) => {
                    let rows: Vec<(i32, Stats)> = rows
                        .into_iter()
                        .filter_map(|(sym, s)| self.ids.get(&sym).map(|&id| (id, s)))
                        .collect();
                    if let Err(e) = store::upsert_stats(&self.pool, &rows).await {
                        tracing::error!(venue = self.venue.key(), error = %e, "stats upsert failed");
                    }
                }
                Err(e) => {
                    tracing::warn!(venue = self.venue.key(), error = %e, "ticker poll failed");
                }
            }
            if self.venue.is_perp() {
                match self.venue.funding(&self.rest).await {
                    Ok(rows) => {
                        let rows: Vec<_> = rows
                            .into_iter()
                            .filter_map(|(sym, f)| self.ids.get(&sym).map(|&id| (id, f)))
                            .collect();
                        if let Err(e) = store::update_funding(&self.pool, &rows).await {
                            tracing::error!(venue = self.venue.key(), error = %e, "funding update failed");
                        }
                    }
                    Err(e) => {
                        tracing::warn!(venue = self.venue.key(), error = %e, "funding poll failed");
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bybit_deltas_merge_into_the_snapshot() {
        let mut t = Tickers::default();
        t.apply(Venue::BybitPerp, r#"{"topic":"tickers.BTCUSDT","type":"snapshot","data":{"symbol":"BTCUSDT","lastPrice":"110","prevPrice24h":"100","highPrice24h":"120","lowPrice24h":"90","volume24h":"5","turnover24h":"550","fundingRate":"0.0001","nextFundingTime":"1797465600000"}}"#);
        t.stats.clear();
        t.apply(Venue::BybitPerp, r#"{"topic":"tickers.BTCUSDT","type":"delta","data":{"symbol":"BTCUSDT","lastPrice":"105"}}"#);
        let s = t.stats["BTCUSDT.P"];
        assert!((s.price - 105.0).abs() < 1e-9 && (s.high - 120.0).abs() < 1e-9);
        let f = t.funding["BTCUSDT.P"];
        assert!((f.rate - 0.0001).abs() < 1e-12);
        assert_eq!(f.next_ms, Some(1_797_465_600_000));
    }

    #[test]
    fn binance_futures_streams_give_stats_and_funding() {
        let mut t = Tickers::default();
        t.apply(Venue::BinancePerp, r#"{"stream":"!miniTicker@arr","data":[{"e":"24hrMiniTicker","s":"XAUUSDT","c":"110","o":"100","h":"120","l":"90","v":"5","q":"550"}]}"#);
        t.apply(Venue::BinancePerp, r#"{"stream":"!markPrice@arr","data":[{"s":"XAUUSDT","r":"0.00000353","T":1797465600000}]}"#);
        assert!((t.stats["XAUUSDT.P"].change_pct() - 10.0).abs() < 1e-9);
        assert_eq!(t.funding["XAUUSDT.P"].next_ms, Some(1_797_465_600_000));
    }
}
