//! Live data of the listed markets (stocks, ETFs, forex, indices, commodity futures).
//!
//! Yahoo's public quote stream pushes about one price a second per liquid symbol. It leaves
//! some markets out (futures, Hong Kong; `quotes.rs` has the dollar pairs), and its volumes
//! are sampled, so charts are also
//! fetched over REST: often for a symbol whose market is open and silent on the stream,
//! rarely for the rest. Both run apart from the group that stores and publishes their bars:
//! one slow request must not hold up every other symbol.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use base64::Engine as _;
use chrono_tz::Tz;
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;

use crate::binance::{Bar, Rest};
use crate::providers::LISTED;
use crate::venue::{Trade, yahoo_chart_window};
use crate::{aggregate, proxy};

/// What a live feed hands to its group.
pub enum LiveEvent {
    Quote {
        native: String,
        quote: Trade,
    },
    /// The newest bars as the venue has them (`minute`: 1m, else 1D), oldest first.
    Bars {
        native: String,
        minute: bool,
        bars: Vec<Bar>,
    },
}

/// Trades around the clock, so a silent connection is a dead one even on weekends.
const HEARTBEAT: &str = "BTC-USD";
const IDLE: Duration = Duration::from_secs(60);

/// Symbols per connection. The server takes 100 and silently ignores the rest.
const STREAM_SYMBOLS: usize = 75;

/// REST cadence for a symbol in its session without stream quotes, and for all others.
const REFRESH_SILENT: Duration = Duration::from_secs(15);
const REFRESH: Duration = Duration::from_secs(120);
/// No quote for this long: the stream doesn't serve the symbol (or is down).
const SILENT_AFTER: Duration = Duration::from_secs(60);
/// Every n-th refresh of a symbol also fetches its daily bar.
const DAY_EVERY: u32 = 5;
/// The client retries for over a minute; the next refresh is better than that.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// When a symbol last had a stream quote.
type Quoted = Arc<Mutex<HashMap<String, Instant>>>;

/// The time zone whose calendar day a symbol's daily bar covers.
fn session_zone(native: &str) -> Tz {
    match native {
        "^N225" => return Tz::Asia__Tokyo,
        "^HSI" => return Tz::Asia__Hong_Kong,
        "^FTSE" => return Tz::Europe__London,
        "^GDAXI" => return Tz::Europe__Berlin,
        _ => {}
    }
    LISTED
        .iter()
        .find(|l| l.native == native)
        .map_or(Tz::UTC, |l| {
            if l.asset_class == "forex" {
                Tz::Europe__London
            } else {
                l.timezone.parse().unwrap_or(Tz::UTC)
            }
        })
}

/// Daily bars are keyed by UTC midnight of the exchange's calendar day, like every other
/// venue's: a session start (14:30 UTC, or 23:00 the day before for forex in summer) would
/// put days into the wrong week or month.
pub fn day_of(zone: Tz, secs: i64) -> i64 {
    use chrono::{Datelike, TimeZone};
    match zone.timestamp_opt(secs, 0).single() {
        Some(t) => aggregate::days_from_civil(i64::from(t.year()), t.month(), t.day()) * 86_400,
        None => secs - secs.rem_euclid(86_400),
    }
}

pub fn session_day(native: &str, secs: i64) -> i64 {
    day_of(session_zone(native), secs)
}

pub async fn run(tx: mpsc::Sender<LiveEvent>, rest: Arc<Rest>, natives: Vec<String>) {
    let quoted = Quoted::default();
    let streams = natives
        .chunks(STREAM_SYMBOLS)
        .map(|chunk| stream(&tx, chunk, &quoted));
    tokio::join!(
        futures_util::future::join_all(streams),
        crate::quotes::run(tx.clone(), &crate::quotes::DOLLAR_PAIRS),
        refresh(&tx, &rest, &natives, &quoted)
    );
}

// ------------------------------------------------------------------ stream

/// One pushed quote.
struct Pricing {
    native: String,
    price: f64,
    time_ms: i64,
    day_volume: i64,
    /// Regular session: charts leave out pre-market, after-hours and overnight trading.
    regular: bool,
}

fn varint(buf: &mut &[u8]) -> Option<u64> {
    let mut out = 0u64;
    for shift in (0..64).step_by(7) {
        let (&b, rest) = buf.split_first()?;
        *buf = rest;
        out |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 {
            return Some(out);
        }
    }
    None
}

fn zigzag(v: u64) -> i64 {
    (v >> 1).cast_signed() ^ -((v & 1).cast_signed())
}

/// The fields we use of the stream's protobuf message.
fn decode(mut buf: &[u8]) -> Option<Pricing> {
    let mut out = Pricing {
        native: String::new(),
        price: 0.0,
        time_ms: 0,
        day_volume: 0,
        regular: false,
    };
    while !buf.is_empty() {
        let tag = varint(&mut buf)?;
        match (tag >> 3, tag & 7) {
            (field, 0) => {
                let v = varint(&mut buf)?;
                match field {
                    3 => out.time_ms = zigzag(v),
                    7 => out.regular = v == 1,
                    9 => out.day_volume = zigzag(v),
                    _ => {}
                }
            }
            (_, 1) => buf = buf.get(8..)?,
            (field, 2) => {
                let len = usize::try_from(varint(&mut buf)?).ok()?;
                if field == 1 {
                    std::str::from_utf8(buf.get(..len)?)
                        .ok()?
                        .clone_into(&mut out.native);
                }
                buf = buf.get(len..)?;
            }
            (field, 5) => {
                if field == 2 {
                    out.price = f64::from(f32::from_le_bytes(buf.get(..4)?.try_into().ok()?));
                }
                buf = buf.get(4..)?;
            }
            _ => return None,
        }
    }
    (!out.native.is_empty() && out.price.is_finite() && out.price != 0.0 && out.time_ms > 0)
        .then_some(out)
}

fn parse(text: &str) -> Option<Pricing> {
    let v: Value = serde_json::from_str(text).ok()?;
    let body = base64::engine::general_purpose::STANDARD
        .decode(v["message"].as_str()?)
        .ok()?;
    decode(&body)
}

/// Volume traded since the symbol's previous quote. After a pause the difference belongs to
/// bars that REST fills, not to the running one.
fn traded(last: Option<(i64, i64)>, p: &Pricing) -> f64 {
    match last {
        Some((volume, time_ms)) if p.day_volume > volume && p.time_ms - time_ms <= 60_000 => {
            (p.day_volume - volume) as f64
        }
        _ => 0.0,
    }
}

async fn stream(tx: &mpsc::Sender<LiveEvent>, natives: &[String], quoted: &Quoted) {
    let mut backoff = Duration::from_secs(1);
    // (day volume, time) of each symbol's last quote.
    let mut last: HashMap<String, (i64, i64)> = HashMap::new();
    while !tx.is_closed() {
        let started = Instant::now();
        if let Err(e) = consume(tx, natives, quoted, &mut last).await {
            tracing::warn!(error = format!("{e:#}"), "listed quote stream ended");
        }
        if started.elapsed() > Duration::from_secs(60) {
            backoff = Duration::from_secs(1);
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(60));
    }
}

async fn consume(
    tx: &mpsc::Sender<LiveEvent>,
    natives: &[String],
    quoted: &Quoted,
    last: &mut HashMap<String, (i64, i64)>,
) -> Result<()> {
    let url = std::env::var("YAHOO_WS_URL")
        .unwrap_or_else(|_| "wss://streamer.finance.yahoo.com/?version=2".into());
    let mut ws = tokio::time::timeout(REQUEST_TIMEOUT, proxy::connect(&url))
        .await
        .context("connect timed out")??;
    let symbols: Vec<&str> = natives
        .iter()
        .map(String::as_str)
        .chain([HEARTBEAT])
        .collect();
    let subscribe = serde_json::json!({ "subscribe": symbols }).to_string();
    ws.send(Message::Text(subscribe.into())).await?;
    tracing::info!(symbols = natives.len(), "listed quote stream connected");
    loop {
        let text = match tokio::time::timeout(IDLE, ws.next()).await {
            Ok(Some(Ok(Message::Text(text)))) => text,
            Ok(Some(Ok(Message::Close(frame)))) => bail!("closed by server: {frame:?}"),
            Ok(Some(Ok(_))) => continue,
            Ok(Some(Err(e))) => return Err(e.into()),
            Ok(None) => bail!("stream ended"),
            Err(_) => bail!("idle for {IDLE:?}"),
        };
        let Some(p) = parse(&text).filter(|p| p.regular && p.native != HEARTBEAT) else {
            continue;
        };
        if let Ok(mut q) = quoted.lock() {
            q.insert(p.native.clone(), Instant::now());
        }
        let qty = traded(last.get(&p.native).copied(), &p);
        // Quotes without a volume field say nothing about the day's total.
        if p.day_volume > 0 {
            last.insert(p.native.clone(), (p.day_volume, p.time_ms));
        }
        let quote = Trade {
            price: p.price,
            qty,
            time_ms: p.time_ms,
        };
        let event = LiveEvent::Quote {
            native: p.native,
            quote,
        };
        if tx.send(event).await.is_err() {
            return Ok(());
        }
    }
}

// ------------------------------------------------------------------ REST refresh

struct Poll {
    native: String,
    at: Instant,
    count: u32,
    /// The symbol's current or next regular session (UNIX seconds).
    session: Option<(i64, i64)>,
    /// When its minutes and its days were last fetched (UNIX seconds).
    fetched: [Option<i64>; 2],
}

/// How far back to ask: enough for late trades, and for everything since the last answer. The
/// startup backfill covers what was before, and Yahoo keeps minutes for about a week.
fn look_back(minute: bool, fetched: Option<i64>, now: i64) -> i64 {
    let (usual, longest) = if minute {
        (1800, 7 * 86_400)
    } else {
        (4 * 86_400, 60 * 86_400)
    };
    let missed = fetched.map_or(0, |t| now - t + 1800);
    missed.clamp(usual, longest)
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs().cast_signed())
}

/// How long to leave a symbol alone between refreshes.
fn period(session: Option<(i64, i64)>, now: i64, silent: bool) -> Duration {
    // Delayed exchanges keep reporting their session for a while after it ended.
    let open = session.is_some_and(|(start, end)| now >= start && now < end + 20 * 60);
    if open && silent {
        REFRESH_SILENT
    } else {
        REFRESH
    }
}

async fn refresh(tx: &mpsc::Sender<LiveEvent>, rest: &Rest, natives: &[String], quoted: &Quoted) {
    let mut polls: Vec<Poll> = natives
        .iter()
        .map(|native| Poll {
            native: native.clone(),
            at: Instant::now(),
            // The startup backfill fetches the daily bars.
            count: 1,
            session: None,
            fetched: [None; 2],
        })
        .collect();
    let mut first = true;
    while !tx.is_closed() {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let now = now_secs();
        let fresh: std::collections::HashSet<String> = quoted.lock().map_or_default(|q| {
            q.iter()
                .filter(|(_, at)| at.elapsed() < SILENT_AFTER)
                .map(|(n, _)| n.clone())
                .collect()
        });
        let due: Vec<&mut Poll> = polls
            .iter_mut()
            .filter(|p| {
                first || p.at.elapsed() >= period(p.session, now, !fresh.contains(&p.native))
            })
            .collect();
        first = false;
        futures_util::stream::iter(due)
            .for_each_concurrent(4, |p| async move {
                if let Err(e) = poll(tx, rest, p).await {
                    tracing::debug!(
                        native = p.native,
                        error = format!("{e:#}"),
                        "refresh failed"
                    );
                }
                p.at = Instant::now();
                p.count = p.count.wrapping_add(1);
            })
            .await;
    }
}

async fn poll(tx: &mpsc::Sender<LiveEvent>, rest: &Rest, p: &mut Poll) -> Result<()> {
    let now = now_secs();
    for minute in [true, false] {
        let back = look_back(minute, p.fetched[usize::from(minute)], now);
        if !minute && !p.count.is_multiple_of(DAY_EVERY) {
            continue;
        }
        let request = yahoo_chart_window(rest, &p.native, minute, now - back, now + 60);
        let chart = tokio::time::timeout(REQUEST_TIMEOUT, request)
            .await
            .context("timed out")??;
        p.session = chart.session.or(p.session);
        p.fetched[usize::from(minute)] = Some(now);
        let bars = chart.bars;
        if !bars.is_empty() {
            let native = p.native.clone();
            let _ = tx
                .send(LiveEvent::Bars {
                    native,
                    minute,
                    bars,
                })
                .await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 86_400;
    /// 2026-12-17 00:00 UTC.
    const DEC17: i64 = 1_797_465_600;

    #[test]
    fn decodes_pushed_quotes() {
        let forex = parse(r#"{"type":"pricing","message":"CghHQlBVU0Q9WBW0dqM/GKCXv6jQaCoDQ0NZMA44AUUn4cs9ZQB4pjrYAQj1AgB4pjr9Aifhyz0="}"#).unwrap();
        assert_eq!(forex.native, "GBPUSD=X");
        assert!((forex.price - 1.277_06).abs() < 1e-5);
        assert_eq!(forex.time_ms, 1_797_486_274_000);
        assert!(forex.regular);
        // Overnight trading of a US ETF is not part of its chart.
        let overnight = parse(r#"{"type":"pricing","message":"CgNTUFkVwyUvRBigl7+o0GgqA1BDWDAUOARFdkYjP2WAFI5A2AEE9QIAUkBB/QJycd8/"}"#).unwrap();
        assert_eq!(overnight.native, "SPY");
        assert!(!overnight.regular);
        assert!(parse("{}").is_none() && decode(&[0x0a, 0xff]).is_none());
    }

    #[test]
    fn volume_is_the_days_growth_between_close_quotes() {
        let p = |day_volume, time_ms| Pricing {
            native: "X".into(),
            price: 1.0,
            time_ms,
            day_volume,
            regular: true,
        };
        assert!(traded(None, &p(500, 0)).abs() < 1e-9);
        assert!((traded(Some((500, 0)), &p(530, 1_000)) - 30.0).abs() < 1e-9);
        assert!(traded(Some((500, 0)), &p(530, 600_000)).abs() < 1e-9);
        assert!(traded(Some((500, 0)), &p(10, 1_000)).abs() < 1e-9);
    }

    #[test]
    fn daily_bars_belong_to_the_exchange_day() {
        // New York opens 14:30 UTC; gold futures at 00:30 UTC are still the day before.
        assert_eq!(session_day("AAPL", DEC17 + 52_200), DEC17);
        assert_eq!(session_day("GC=F", DEC17 + 1_800), DEC17 - DAY);
        assert_eq!(session_day("GC=F", DEC17 + 5 * 3600), DEC17);
        assert_eq!(session_day("^N225", DEC17 - 3600), DEC17);
        // London midnight in summer is 23:00 UTC: 2026-07-01 starts on June 30.
        let july1 = aggregate::days_from_civil(2026, 7, 1) * DAY;
        assert_eq!(session_day("EURUSD=X", july1 - 3600), july1);
        assert_eq!(session_day("EURUSD=X", DEC17), DEC17);
    }

    #[test]
    fn an_outage_is_asked_back_in_full() {
        assert_eq!(look_back(true, None, 100_000), 1800);
        assert_eq!(look_back(true, Some(99_985), 100_000), 1815);
        assert_eq!(look_back(true, Some(92_800), 100_000), 9_000);
        assert_eq!(look_back(true, Some(0), 10_000_000), 7 * DAY);
        assert_eq!(look_back(false, Some(99_985), 100_000), 4 * DAY);
    }

    #[test]
    fn open_markets_without_stream_quotes_are_polled_often() {
        let session = Some((100, 200));
        assert_eq!(period(session, 150, true), REFRESH_SILENT);
        assert_eq!(period(session, 150, false), REFRESH);
        assert_eq!(period(session, 50, true), REFRESH);
        assert_eq!(period(None, 150, true), REFRESH);
    }
}
