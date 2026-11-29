//! Market-data ingest: Binance REST backfill + live kline stream →
//! `TimescaleDB` (1m and 1d base tables) + Redis pub/sub (`bars:{ticker}:{interval}`).

#![allow(clippy::missing_errors_doc)] // internal service crate

pub mod aggregate;
pub mod backfill;
pub mod binance;
pub mod live;
pub mod proxy;
pub mod stats;
pub mod store;
pub mod universe;
pub mod venue;

use std::collections::HashMap;

pub const EXCHANGE: &str = "BINANCE";

/// A tracked instrument.
#[derive(Debug, Clone)]
pub struct Instrument {
    pub id: i32,
    /// Our symbol, e.g. `BTCUSDT`.
    pub symbol: String,
    /// The venue's spelling, e.g. `btc_usdt` on `LBank`.
    pub native: String,
    pub venue: venue::Venue,
    /// Canonical ticker, e.g. `BINANCE:BTCUSDT`.
    pub ticker: String,
    /// Days of 1m history to backfill on first sight (per tier).
    pub minute_days: i64,
    /// Also follow its trade stream: live bars move with every trade instead of the
    /// venue's kline cadence (Binance spot pushes klines only every ~2 s).
    pub trades: bool,
}

pub type Instruments = HashMap<String, Instrument>;

/// Redis channel for a ticker/interval.
pub fn channel(ticker: &str, interval: &str) -> String {
    format!("bars:{ticker}:{interval}")
}
