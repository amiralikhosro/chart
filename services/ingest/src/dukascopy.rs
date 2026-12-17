//! Dukascopy public spot feed: bid candles and ticks for metals and oil CFDs.
//!
//! FXCM's public candle archive does not include XAUUSD, and its REST API needs a
//! Trading Station token, so spot gold is this feed rather than a broker login.
//! Files are LZMA `.bi5`. Candle months in the path are zero-based (January = `00`).
//! The current UTC day often has ticks before its minute file is published.
//! Files come out after each hour ends; live bars are built from `quotes.rs`.

use std::io::Cursor;

use anyhow::{Context, Result, bail};

use crate::aggregate::{civil_from_days, days_from_civil};
use crate::binance::{Bar, Rest, SymbolMeta};
use crate::store::{self, Table, Version};

/// One spot instrument. `scale` turns the integer price into a quote.
pub struct Spot {
    pub native: &'static str,
    pub symbol: &'static str,
    pub base: &'static str,
    pub name: &'static str,
    pub precision: u8,
    pub scale: f64,
}

/// Spot metals and oil. Symbols match the futures tickers so a chart can switch provider.
pub const SPOTS: &[Spot] = &[
    Spot {
        native: "XAUUSD",
        symbol: "XAUUSD",
        base: "XAU",
        name: "Gold / US Dollar",
        precision: 3,
        scale: 1_000.0,
    },
    Spot {
        native: "XAGUSD",
        symbol: "XAGUSD",
        base: "XAG",
        name: "Silver / US Dollar",
        precision: 3,
        scale: 1_000.0,
    },
    Spot {
        native: "LIGHTCMDUSD",
        symbol: "OIL",
        base: "OIL",
        name: "WTI Crude Oil spot",
        precision: 3,
        scale: 1_000.0,
    },
    Spot {
        native: "BRENTCMDUSD",
        symbol: "BRENT",
        base: "BRENT",
        name: "Brent Crude Oil spot",
        precision: 3,
        scale: 1_000.0,
    },
];

const CANDLE: usize = 24;
const TICK: usize = 20;

#[must_use]
pub fn universe() -> Vec<SymbolMeta> {
    SPOTS
        .iter()
        .map(|s| SymbolMeta {
            symbol: s.symbol.to_owned(),
            native: s.native.to_owned(),
            base: s.base.to_owned(),
            quote: "USD".into(),
            precision: s.precision,
            name: s.name.to_owned(),
            exchange: "DUKASCOPY".into(),
            asset_class: "commodity".into(),
            timezone: "UTC".into(),
            contract: 1.0,
        })
        .collect()
}

fn spot(native: &str) -> Result<&'static Spot> {
    SPOTS
        .iter()
        .find(|s| s.native == native)
        .with_context(|| format!("unknown Dukascopy instrument {native}"))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn day_start_ms(ms: i64) -> i64 {
    ms.div_euclid(86_400_000) * 86_400_000
}

fn parts(ms: i64) -> (i64, u32, u32, u32) {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let hour = u32::try_from(tod / 3600).unwrap_or(0);
    (y, m, d, hour)
}

fn month_start_ms(year: i64, month: u32) -> i64 {
    days_from_civil(year, month, 1) * 86_400_000
}

fn next_month(year: i64, month: u32) -> (i64, u32) {
    if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    }
}

/// Minute candles live under `YYYY/MM/DD`, with `MM` zero-based.
#[must_use]
pub fn minute_path(native: &str, year: i64, month: u32, day: u32) -> String {
    format!(
        "/{native}/{year}/{:02}/{day:02}/BID_candles_min_1.bi5",
        month.saturating_sub(1)
    )
}

#[must_use]
pub fn hour_path(native: &str, year: i64, month: u32) -> String {
    format!(
        "/{native}/{year}/{:02}/BID_candles_hour_1.bi5",
        month.saturating_sub(1)
    )
}

#[must_use]
pub fn day_path(native: &str, year: i64) -> String {
    format!("/{native}/{year}/BID_candles_day_1.bi5")
}

#[must_use]
pub fn tick_path(native: &str, year: i64, month: u32, day: u32, hour: u32) -> String {
    format!(
        "/{native}/{year}/{:02}/{day:02}/{hour:02}h_ticks.bi5",
        month.saturating_sub(1)
    )
}

fn decompress(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut input = Cursor::new(bytes);
    let mut out = Vec::new();
    lzma_rs::lzma_decompress(&mut input, &mut out).with_context(|| {
        format!(
            "dukascopy lzma ({} bytes, head {:02x?})",
            bytes.len(),
            &bytes[..bytes.len().min(4)]
        )
    })?;
    Ok(out)
}

fn u32_be(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

fn f32_be(b: &[u8]) -> f32 {
    f32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

/// Decode bid candles. Record: seconds from `origin`, open, close, low, high, volume.
pub fn decode_candles(bytes: &[u8], origin_ms: i64, scale: f64) -> Result<Vec<Bar>> {
    let plain = decompress(bytes)?;
    if plain.len() % CANDLE != 0 {
        bail!("dukascopy candle length {}", plain.len());
    }
    let mut bars = Vec::with_capacity(plain.len() / CANDLE);
    for rec in plain.as_chunks::<CANDLE>().0 {
        let volume = f64::from(f32_be(&rec[20..24]));
        // Closed-session fillers are a flat zero-volume print. Leave those slots empty.
        if volume <= 0.0 {
            continue;
        }
        let open = f64::from(u32_be(&rec[4..8])) / scale;
        let close = f64::from(u32_be(&rec[8..12])) / scale;
        let low = f64::from(u32_be(&rec[12..16])) / scale;
        let high = f64::from(u32_be(&rec[16..20])) / scale;
        if !(open.is_finite() && high.is_finite() && low.is_finite() && close.is_finite()) {
            continue;
        }
        bars.push(Bar {
            time: origin_ms / 1000 + i64::from(u32_be(&rec[0..4])),
            open,
            high,
            low,
            close,
            volume,
        });
    }
    Ok(bars)
}

struct Tick {
    time_ms: i64,
    bid: f64,
    volume: f64,
}

fn decode_ticks(bytes: &[u8], hour_ms: i64, scale: f64) -> Result<Vec<Tick>> {
    let plain = decompress(bytes)?;
    if plain.len() % TICK != 0 {
        bail!("dukascopy tick length {}", plain.len());
    }
    let mut ticks = Vec::with_capacity(plain.len() / TICK);
    for rec in plain.as_chunks::<TICK>().0 {
        let bid = f64::from(u32_be(&rec[8..12])) / scale;
        let volume = f64::from(f32_be(&rec[16..20]));
        if !bid.is_finite() || bid <= 0.0 {
            continue;
        }
        ticks.push(Tick {
            time_ms: hour_ms + i64::from(u32_be(&rec[0..4])),
            bid,
            volume: volume.max(0.0),
        });
    }
    Ok(ticks)
}

fn fold_ticks(ticks: &[Tick], step_ms: i64) -> Vec<Bar> {
    let mut bars: Vec<Bar> = Vec::new();
    for tick in ticks {
        let time = tick.time_ms.div_euclid(step_ms) * step_ms / 1000;
        match bars.last_mut() {
            Some(bar) if bar.time == time => {
                bar.high = bar.high.max(tick.bid);
                bar.low = bar.low.min(tick.bid);
                bar.close = tick.bid;
                bar.volume += tick.volume;
            }
            _ => bars.push(Bar {
                time,
                open: tick.bid,
                high: tick.bid,
                low: tick.bid,
                close: tick.bid,
                volume: tick.volume,
            }),
        }
    }
    bars
}

pub(crate) fn fold_days(bars: &[Bar]) -> Vec<Bar> {
    let mut days: Vec<Bar> = Vec::new();
    for bar in bars {
        let time = bar.time.div_euclid(86_400) * 86_400;
        match days.last_mut() {
            Some(day) if day.time == time => {
                day.high = day.high.max(bar.high);
                day.low = day.low.min(bar.low);
                day.close = bar.close;
                day.volume += bar.volume;
            }
            _ => days.push(Bar { time, ..*bar }),
        }
    }
    days
}

async fn fetch(rest: &Rest, path: &str) -> Result<Option<Vec<u8>>> {
    rest.get_bytes(path).await
}

async fn minutes_of_day(
    rest: &Rest,
    native: &str,
    scale: f64,
    day_ms: i64,
    from_ms: i64,
    to_ms: i64,
) -> Result<Vec<Bar>> {
    let (year, month, day, _) = parts(day_ms);
    if let Some(bytes) = fetch(rest, &minute_path(native, year, month, day)).await? {
        let mut bars = decode_candles(&bytes, day_ms, scale)?;
        bars.retain(|b| b.time * 1000 >= from_ms && b.time * 1000 < to_ms);
        return Ok(bars);
    }
    let start_hour = parts(from_ms.max(day_ms)).3;
    let end_ms = to_ms.min(day_ms + 86_400_000).min(now_ms() + 60_000);
    if end_ms <= from_ms {
        return Ok(Vec::new());
    }
    let end_hour = parts(end_ms.saturating_sub(1).max(day_ms)).3;
    let mut ticks = Vec::new();
    for hour in start_hour..=end_hour {
        let hour_ms = day_ms + i64::from(hour) * 3_600_000;
        if let Some(bytes) = fetch(rest, &tick_path(native, year, month, day, hour)).await? {
            ticks.extend(decode_ticks(&bytes, hour_ms, scale)?);
        }
    }
    let mut bars = fold_ticks(&ticks, 60_000);
    bars.retain(|b| b.time * 1000 >= from_ms && b.time * 1000 < to_ms);
    Ok(bars)
}

/// Ticks of one UTC hour. `None`: the hour's file is not published (yet).
async fn ticks_of_hour(rest: &Rest, native: &str, hour_ms: i64) -> Result<Option<Vec<Tick>>> {
    let scale = spot(native)?.scale;
    let (year, month, day, hour) = parts(hour_ms);
    let Some(bytes) = fetch(rest, &tick_path(native, year, month, day, hour)).await? else {
        return Ok(None);
    };
    Ok(Some(decode_ticks(&bytes, hour_ms, scale)?))
}

/// 1m first, with the day they belong to: 1s rows mark the hour as done. They replace bars built from live quotes.
async fn store_hour(pool: &sqlx::PgPool, id: i32, ticks: &[Tick]) -> Result<()> {
    store::upsert_bars(
        pool,
        Table::Minute,
        id,
        &fold_ticks(ticks, 60_000),
        Version::Settled,
    )
    .await?;
    if let Some(t) = ticks.first() {
        store::day_from_minutes(pool, id, day_start_ms(t.time_ms) / 1000).await?;
    }
    store::upsert_bars(
        pool,
        Table::Second,
        id,
        &fold_ticks(ticks, 1_000),
        Version::Settled,
    )
    .await
}

/// Hours of 1s history kept filled: just inside the 3-day retention of `bars_1s`.
const SECONDS_HOURS: i64 = 70;
/// An hour still unpublished after this long was a closed session.
const GIVE_UP_HOURS: i64 = 6;

/// Finished UTC hours to have 1s bars for, newest first (the chart opens at the newest).
fn finished_hours(now_ms: i64) -> impl Iterator<Item = i64> {
    let current = now_ms.div_euclid(3_600_000);
    (1..=SECONDS_HOURS).map(move |n| (current - n) * 3_600_000)
}

/// Fills `bars_1s` (and `bars_1m`) from the hourly tick files. An hour is published only after
/// it ends; until then the bars come from live quotes (`quotes.rs`), except Brent's.
pub async fn run_seconds(
    rest: std::sync::Arc<Rest>,
    pool: sqlx::PgPool,
    instruments: Vec<crate::Instrument>,
) {
    let mut done = std::collections::HashSet::new();
    for inst in &instruments {
        match store::stored_second_hours(&pool, inst.id).await {
            // One hour is one upsert statement: any row means the whole hour is there.
            Ok(hours) => done.extend(hours.into_iter().map(|h| (inst.id, h * 1000))),
            Err(e) => tracing::warn!(ticker = %inst.ticker, error = %e, "1s hours lookup failed"),
        }
    }
    loop {
        let now = now_ms();
        for hour_ms in finished_hours(now) {
            for inst in &instruments {
                if done.contains(&(inst.id, hour_ms)) {
                    continue;
                }
                let stored = match ticks_of_hour(&rest, &inst.native, hour_ms).await {
                    Ok(Some(ticks)) => store_hour(&pool, inst.id, &ticks).await.map(|()| true),
                    Ok(None) => Ok(now - hour_ms > GIVE_UP_HOURS * 3_600_000),
                    Err(e) => Err(e),
                };
                match stored {
                    Ok(true) => {
                        done.insert((inst.id, hour_ms));
                    }
                    Ok(false) => {}
                    Err(e) => {
                        tracing::warn!(ticker = %inst.ticker, hour_ms, error = %e, "1s hour failed; retrying");
                    }
                }
            }
        }
        done.retain(|(_, h)| now - h <= (SECONDS_HOURS + 1) * 3_600_000);
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    }
}

async fn days_of_month(
    rest: &Rest,
    native: &str,
    scale: f64,
    year: i64,
    month: u32,
    from_ms: i64,
) -> Result<Vec<Bar>> {
    if let Some(bytes) = fetch(rest, &hour_path(native, year, month)).await? {
        let hours = decode_candles(&bytes, month_start_ms(year, month), scale)?;
        let mut days = fold_days(&hours);
        days.retain(|b| b.time * 1000 >= from_ms);
        return Ok(days);
    }
    let (ny, nm) = next_month(year, month);
    let month_end = month_start_ms(ny, nm);
    let mut day = month_start_ms(year, month).max(day_start_ms(from_ms));
    let now = now_ms();
    let mut minutes = Vec::new();
    while day < month_end && day <= now {
        minutes.extend(minutes_of_day(rest, native, scale, day, day, day + 86_400_000).await?);
        day += 86_400_000;
    }
    let mut days = fold_days(&minutes);
    days.retain(|b| b.time * 1000 >= from_ms);
    Ok(days)
}

/// One page of spot history. Minutes page by UTC day, daily bars by year, and the
/// current year by month (its year file is published after the year closes).
pub async fn klines(
    rest: &Rest,
    native: &str,
    minute: bool,
    start_ms: i64,
) -> Result<(Vec<Bar>, Option<i64>)> {
    let scale = spot(native)?.scale;
    let now = now_ms();
    if minute {
        let day = day_start_ms(start_ms);
        let next_day = day + 86_400_000;
        let bars = minutes_of_day(
            rest,
            native,
            scale,
            day,
            start_ms,
            next_day.min(now + 60_000),
        )
        .await?;
        let next = (next_day < now).then_some(next_day);
        return Ok((bars, next));
    }
    let (year, month, _, _) = parts(start_ms);
    let (now_year, now_month, _, _) = parts(now);
    if year < now_year {
        let origin = days_from_civil(year, 1, 1) * 86_400_000;
        let bars = if let Some(bytes) = fetch(rest, &day_path(native, year)).await? {
            let mut bars = decode_candles(&bytes, origin, scale)?;
            bars.retain(|b| b.time * 1000 >= start_ms);
            bars
        } else {
            let mut bars = Vec::new();
            for m in 1..=12 {
                bars.extend(days_of_month(rest, native, scale, year, m, start_ms).await?);
            }
            bars
        };
        let next = days_from_civil(year + 1, 1, 1) * 86_400_000;
        return Ok((bars, Some(next)));
    }
    let bars = days_of_month(rest, native, scale, year, month, start_ms).await?;
    let (ny, nm) = next_month(year, month);
    let next_ms = month_start_ms(ny, nm);
    let next = (year < now_year || month < now_month)
        .then_some(next_ms)
        .filter(|n| *n < now);
    Ok((bars, next))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candle_bytes(origin_unused: u32) -> Vec<u8> {
        let _ = origin_unused;
        let mut plain = Vec::new();
        // t, open, close, low, high, volume. Gold scale 1000 → 3656.905.
        let rows: [(u32, u32, u32, u32, u32, f32); 3] = [
            (0, 3_656_905, 3_656_800, 3_656_700, 3_657_000, 1.5),
            (60, 3_656_800, 3_657_100, 3_656_800, 3_657_200, 0.0),
            (120, 3_657_100, 3_657_050, 3_656_900, 3_657_150, 0.4),
        ];
        for (t, o, c, l, h, v) in rows {
            plain.extend_from_slice(&t.to_be_bytes());
            plain.extend_from_slice(&o.to_be_bytes());
            plain.extend_from_slice(&c.to_be_bytes());
            plain.extend_from_slice(&l.to_be_bytes());
            plain.extend_from_slice(&h.to_be_bytes());
            plain.extend_from_slice(&v.to_be_bytes());
        }
        let mut packed = Vec::new();
        lzma_rs::lzma_compress(&mut Cursor::new(plain), &mut packed).unwrap();
        packed
    }

    #[test]
    fn paths_use_zero_based_months() {
        assert_eq!(
            minute_path("XAUUSD", 2026, 12, 15),
            "/XAUUSD/2026/11/15/BID_candles_min_1.bi5"
        );
        assert_eq!(
            hour_path("XAUUSD", 2026, 1),
            "/XAUUSD/2026/00/BID_candles_hour_1.bi5"
        );
        assert_eq!(
            day_path("XAUUSD", 2025),
            "/XAUUSD/2025/BID_candles_day_1.bi5"
        );
        assert_eq!(
            tick_path("XAUUSD", 2026, 12, 16, 12),
            "/XAUUSD/2026/11/16/12h_ticks.bi5"
        );
    }

    #[test]
    fn candles_use_bid_scale_and_skip_closed_fillers() {
        let bars = decode_candles(&candle_bytes(0), 1_765_756_800_000, 1_000.0).unwrap();
        assert_eq!(bars.len(), 2);
        assert!((bars[0].open - 3656.905).abs() < 1e-9);
        assert!((bars[0].close - 3656.800).abs() < 1e-9);
        assert!((bars[0].low - 3656.700).abs() < 1e-9);
        assert!((bars[0].high - 3657.000).abs() < 1e-9);
        assert_eq!(bars[1].time, bars[0].time + 120);
    }

    #[test]
    fn ticks_fold_into_bid_minutes() {
        let mut plain = Vec::new();
        for (ms, bid, vol) in [
            (100u32, 3_656_905u32, 0.2f32),
            (1_500, 3_657_200, 0.1),
            (60_100, 3_656_800, 0.3),
        ] {
            plain.extend_from_slice(&ms.to_be_bytes());
            plain.extend_from_slice(&3_657_000u32.to_be_bytes());
            plain.extend_from_slice(&bid.to_be_bytes());
            plain.extend_from_slice(&0.1f32.to_be_bytes());
            plain.extend_from_slice(&vol.to_be_bytes());
        }
        let mut packed = Vec::new();
        lzma_rs::lzma_compress(&mut Cursor::new(plain), &mut packed).unwrap();
        let ticks = decode_ticks(&packed, 1_000_000, 1_000.0).unwrap();
        let bars = fold_ticks(&ticks, 60_000);
        assert_eq!(bars.len(), 2);
        assert!((bars[0].open - 3656.905).abs() < 1e-9);
        assert!((bars[0].high - 3657.200).abs() < 1e-9);
        assert!((bars[0].close - 3657.200).abs() < 1e-9);
        assert!((bars[1].close - 3656.800).abs() < 1e-9);
    }

    #[test]
    fn seconds_cover_finished_hours_only_newest_first() {
        let hour = 3_600_000;
        let hours: Vec<i64> = finished_hours(100 * hour + 5).collect();
        assert_eq!(hours[..2], [99 * hour, 98 * hour]);
        assert_eq!(hours.len(), 70);
    }

    #[test]
    fn universe_lists_spot_gold_beside_the_futures_symbol() {
        let metas = universe();
        assert!(metas.iter().any(|m| {
            m.symbol == "XAUUSD" && m.native == "XAUUSD" && m.exchange == "DUKASCOPY"
        }));
        assert!(
            metas
                .iter()
                .any(|m| m.symbol == "OIL" && m.native == "LIGHTCMDUSD")
        );
    }
}
