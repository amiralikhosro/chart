//! Live spot quotes, for what has no live source of its own: the Dukascopy instruments, whose
//! files are published only after each hour ends, and forex pairs missing on Yahoo's stream. Swissquote's public quote page data (no key) gives the current bid; its
//! bars carry no volume, so Dukascopy's files replace them as soon as they are out.
//! `INGEST_SPOT_QUOTES=0` turns it off.

use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;

use crate::listed::LiveEvent;
use crate::venue::{Trade, int, num};

const EVERY: Duration = Duration::from_secs(1);

/// The first request also opens the connection, whose handshakes can take 5-7 s on a slow
/// network: with a shorter limit none would ever be opened.
const TIMEOUT: Duration = Duration::from_secs(20);

/// A native symbol and the quote feed's spelling of it.
pub type Pair = (&'static str, &'static str);

/// The Dukascopy instruments. The feed has no Brent.
pub const SPOT_PAIRS: [Pair; 3] = [
    ("XAUUSD", "XAU/USD"),
    ("XAGUSD", "XAG/USD"),
    ("LIGHTCMDUSD", "OIL/USD"),
];

/// Pairs quoted per US dollar: Yahoo streams the other ones only.
pub const DOLLAR_PAIRS: [Pair; 5] = [
    ("USDJPY=X", "USD/JPY"),
    ("USDCHF=X", "USD/CHF"),
    ("USDCAD=X", "USD/CAD"),
    ("USDCNH=X", "USD/CNH"),
    ("USDMXN=X", "USD/MXN"),
];

/// The best bid over the feed's servers and account types (the tightest spread).
fn best_bid(v: &Value) -> Option<Trade> {
    let servers = v.as_array()?;
    let time_ms = servers.iter().filter_map(|s| int(&s["ts"])).max()?;
    let price = servers
        .iter()
        .filter_map(|s| s["spreadProfilePrices"].as_array())
        .flatten()
        .filter_map(|p| num(&p["bid"]))
        .filter(|p| p.is_finite() && *p > 0.0)
        .max_by(f64::total_cmp)?;
    Some(Trade {
        price,
        qty: 0.0,
        time_ms,
    })
}

async fn fetch(http: &reqwest::Client, pair: &str) -> anyhow::Result<Option<Trade>> {
    let base = std::env::var("SPOT_QUOTES_URL").unwrap_or_else(|_| {
        "https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument".into()
    });
    let body: Value = http
        .get(format!("{base}/{pair}"))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(best_bid(&body))
}

/// Sends every price change until the receiver is gone.
pub async fn run(tx: mpsc::Sender<LiveEvent>, pairs: &[Pair]) {
    if std::env::var("INGEST_SPOT_QUOTES").is_ok_and(|v| v.trim() == "0") {
        // Keep the channel open: the receiver still writes and reseeds.
        return tx.closed().await;
    }
    let http = match reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent("charting-ingest/0.0")
        .build()
    {
        Ok(http) => http,
        Err(e) => {
            tracing::error!(error = %e, "spot quotes client");
            return tx.closed().await;
        }
    };
    futures_util::future::join_all(
        pairs
            .iter()
            .map(|&(native, pair)| follow(&http, &tx, native, pair)),
    )
    .await;
}

async fn follow(
    http: &reqwest::Client,
    tx: &mpsc::Sender<LiveEvent>,
    native: &'static str,
    pair: &str,
) {
    let mut every = tokio::time::interval(EVERY);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last: Option<Trade> = None;
    let mut failures = 0u32;
    loop {
        every.tick().await;
        match fetch(http, pair).await {
            Ok(quote) => {
                failures = 0;
                let Some(q) = quote else { continue };
                // A closed market keeps answering its last price: only changes are live, and
                // the first answer may be that stale price.
                let moved = last.is_some_and(|l| {
                    q.time_ms > l.time_ms && (q.price - l.price).abs() > f64::EPSILON
                });
                if moved {
                    let event = LiveEvent::Quote {
                        native: native.to_owned(),
                        quote: q,
                    };
                    if tx.send(event).await.is_err() {
                        return;
                    }
                }
                if moved || last.is_none() {
                    last = Some(q);
                }
            }
            Err(e) => {
                if tx.is_closed() {
                    return;
                }
                failures += 1;
                if failures.is_power_of_two() {
                    tracing::warn!(pair, failures, error = %e, "spot quote failed");
                }
                tokio::time::sleep(EVERY * failures.min(30)).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_best_bid_and_newest_time() {
        let v = serde_json::json!([
            {"spreadProfilePrices": [{"bid": 3658.664, "ask": 3659.326}, {"bid": 3658.743, "ask": 3659.247}], "ts": 1_797_456_460_780_i64},
            {"spreadProfilePrices": [{"bid": 3658.65, "ask": 3659.34}], "ts": 1_797_456_460_800_i64}
        ]);
        let q = best_bid(&v).unwrap();
        assert!((q.price - 3658.743).abs() < 1e-9);
        assert_eq!(q.time_ms, 1_797_456_460_800);
        assert!(best_bid(&serde_json::json!([])).is_none());
    }
}
