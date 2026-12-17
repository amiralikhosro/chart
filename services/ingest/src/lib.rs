//! Market-data ingest: Binance REST backfill + live kline stream →
//! `TimescaleDB` (1m and 1d base tables) + Redis pub/sub (`bars:{ticker}:{interval}`).

#![allow(clippy::missing_errors_doc)] // internal service crate

pub mod aggregate;
pub mod archive;
pub mod backfill;
pub mod binance;
pub mod dukascopy;
pub mod listed;
pub mod live;
pub mod outage;
pub mod providers;
pub mod proxy;
pub mod quotes;
pub mod seconds;
pub mod stats;
pub mod store;
pub mod trades;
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
    /// Also follow its trade stream: it builds the 1s bars and, where it shares the kline
    /// socket, moves live bars with every trade (Binance spot klines come every ~2 s).
    pub trades: bool,
    /// Base units per traded unit on the trade stream (see `SymbolMeta::contract`).
    pub contract: f64,
}

pub type Instruments = HashMap<String, Instrument>;

/// Redis channel for a ticker/interval.
pub fn channel(ticker: &str, interval: &str) -> String {
    format!("bars:{ticker}:{interval}")
}
