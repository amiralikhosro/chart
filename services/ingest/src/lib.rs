//! Market-data ingest: Binance REST backfill + live kline stream →
//! `TimescaleDB` (1m and 1d base tables) + Redis pub/sub (`bars:{ticker}:{interval}`).

#![allow(clippy::missing_errors_doc)] // internal service crate

pub mod backfill;
pub mod binance;
pub mod live;
pub mod proxy;
pub mod store;

use std::collections::HashMap;

pub const EXCHANGE: &str = "BINANCE";

/// A tracked instrument.
#[derive(Debug, Clone)]
pub struct Instrument {
    pub id: i32,
    /// Exchange symbol, e.g. `BTCUSDT`.
    pub symbol: String,
    /// Canonical ticker, e.g. `BINANCE:BTCUSDT`.
    pub ticker: String,
}

pub type Instruments = HashMap<String, Instrument>;

/// Redis channel for a ticker/interval.
pub fn channel(ticker: &str, interval: &str) -> String {
    format!("bars:{ticker}:{interval}")
}
