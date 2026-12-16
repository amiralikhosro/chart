//! Finished days of Binance perpetuals from Binance's public download archive
//! (`data.binance.vision`): one zipped CSV of 1m klines per symbol and UTC day, out a few
//! hours after the day ends. Fills days the REST backfill could not get (it refuses some
//! locations) or that fell into downtime. Days already complete are left alone.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use futures_util::StreamExt;
use sqlx::PgPool;

use crate::Instrument;
use crate::aggregate::civil_from_days;
use crate::binance::Bar;
use crate::store::{self, Table};

const DAYS: i64 = 30;
const EVERY: Duration = Duration::from_secs(3600);
const CONCURRENCY: usize = 4;
/// A day still missing from the archive after this many days never traded (new listing).
const GIVE_UP_DAYS: i64 = 3;
/// An uncompressed day is ~160 KB.
const MAX_CSV: u64 = 4 << 20;

fn path(native: &str, day: i64) -> String {
    let (y, m, d) = civil_from_days(day);
    format!("/data/futures/um/daily/klines/{native}/1m/{native}-1m-{y}-{m:02}-{d:02}.zip")
}

/// The only file of a zip archive (stored or deflated).
fn unzip(zip: &[u8]) -> Result<String> {
    let u16_at = |i: usize| -> Result<usize> {
        let b = zip.get(i..i + 2).context("short zip")?;
        Ok(usize::from(u16::from_le_bytes([b[0], b[1]])))
    };
    if !zip.starts_with(b"PK\x03\x04") {
        bail!("not a zip file");
    }
    let data = zip
        .get(30 + u16_at(26)? + u16_at(28)?..)
        .context("short zip")?;
    let mut out = String::new();
    match u16_at(8)? {
        8 => {
            // Deflate marks its own end, so the size fields are not needed.
            flate2::read::DeflateDecoder::new(data)
                .take(MAX_CSV)
                .read_to_string(&mut out)?;
        }
        m => bail!("zip method {m}"),
    }
    Ok(out)
}

fn parse(csv: &str) -> Vec<Bar> {
    csv.lines()
        .filter_map(|l| {
            let mut f = l.split(',');
            // The header line fails here.
            let time = f.next()?.parse::<i64>().ok()? / 1000;
            let mut n = || f.next()?.parse::<f64>().ok();
            Some(Bar {
                time,
                open: n()?,
                high: n()?,
                low: n()?,
                close: n()?,
                volume: n()?,
            })
        })
        .collect()
}

async fn fetch(http: &reqwest::Client, url: &str) -> Result<Option<Vec<Bar>>> {
    let r = http.get(url).send().await?;
    if r.status().as_u16() == 404 {
        return Ok(None);
    }
    let body = r.error_for_status()?.bytes().await?;
    Ok(Some(parse(&unzip(&body)?)))
}

pub async fn run(pool: PgPool, instruments: Vec<Instrument>) {
    let base = std::env::var("BINANCE_ARCHIVE_URL")
        .unwrap_or_else(|_| "https://data.binance.vision".into());
    let http = match reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .user_agent("charting-ingest/0.0")
        .build()
    {
        Ok(http) => http,
        Err(e) => {
            tracing::error!(error = %e, "archive client");
            return std::future::pending().await;
        }
    };
    let ids: Vec<i32> = instruments.iter().map(|i| i.id).collect();
    let instruments = Arc::new(instruments);
    let mut absent: HashSet<(i32, i64)> = HashSet::new();
    loop {
        match store::minutes_per_day(&pool, &ids, DAYS).await {
            Ok(counts) => {
                let missing = missing_days(&ids, &counts, &absent, now_days());
                let results: Vec<_> = futures_util::stream::iter(missing)
                    .map(|(i, day)| {
                        let (http, pool, base) = (http.clone(), pool.clone(), base.clone());
                        let instruments = instruments.clone();
                        async move {
                            let inst = &instruments[i];
                            let r = fill(&http, &pool, &base, inst.id, &inst.native, day).await;
                            ((inst.id, day), r)
                        }
                    })
                    .buffer_unordered(CONCURRENCY)
                    .collect()
                    .await;
                let (mut filled, mut failed) = (0, 0);
                for (key, r) in results {
                    match r {
                        Ok(true) => {
                            filled += 1;
                            // Days with real gaps stay short of 1440 bars: once is enough.
                            absent.insert(key);
                        }
                        Ok(false) if now_days() - key.1 > GIVE_UP_DAYS => {
                            absent.insert(key);
                        }
                        Ok(false) => {}
                        Err(e) => {
                            failed += 1;
                            tracing::debug!(id = key.0, day = key.1, error = %e, "archive day failed");
                        }
                    }
                }
                if filled + failed > 0 {
                    tracing::info!(filled, failed, "binance futures archive pass done");
                }
            }
            Err(e) => tracing::warn!(error = %e, "archive day counts failed"),
        }
        tokio::time::sleep(EVERY).await;
    }
}

fn now_days() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs().cast_signed() / 86_400)
}

/// `(instrument index, UTC day)` of incomplete finished days, newest first.
fn missing_days(
    ids: &[i32],
    counts: &HashMap<(i32, i64), i64>,
    absent: &HashSet<(i32, i64)>,
    today: i64,
) -> Vec<(usize, i64)> {
    (1..DAYS)
        .map(|n| today - n)
        .flat_map(|day| ids.iter().enumerate().map(move |(i, &id)| (i, id, day)))
        .filter(|&(_, id, day)| {
            counts.get(&(id, day)).copied().unwrap_or(0) < 1440 && !absent.contains(&(id, day))
        })
        .map(|(i, _, day)| (i, day))
        .collect()
}

async fn fill(
    http: &reqwest::Client,
    pool: &PgPool,
    base: &str,
    id: i32,
    native: &str,
    day: i64,
) -> Result<bool> {
    let Some(minutes) = fetch(http, &format!("{base}{}", path(native, day))).await? else {
        return Ok(false);
    };
    store::upsert_bars(pool, Table::Minute, id, &minutes).await?;
    store::upsert_bars(pool, Table::Day, id, &crate::dukascopy::fold_days(&minutes)).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn reads_a_zipped_day() {
        let csv = "open_time,open,high,low,close,volume,close_time\n1797206400000,3742.17,3743.50,3740.31,3742.67,569.135,1797206459999\n";
        let mut enc =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(csv.as_bytes()).unwrap();
        let mut zip = b"PK\x03\x04\x14\0\0\0\x08\0".to_vec();
        zip.resize(26, 0);
        zip.extend([5, 0, 0, 0]);
        zip.extend(b"a.csv");
        zip.extend(enc.finish().unwrap());
        zip.extend(b"PK\x01\x02 central directory");
        let bars = parse(&unzip(&zip).unwrap());
        assert_eq!(bars.len(), 1);
        assert_eq!(bars[0].time, 1_797_206_400);
        assert!((bars[0].volume - 569.135).abs() < 1e-9);
        assert!(unzip(b"<html>").is_err());
    }

    #[test]
    fn only_incomplete_finished_days_are_fetched() {
        let counts = HashMap::from([((7, 99), 1440), ((7, 98), 12)]);
        let absent = HashSet::from([(7, 97)]);
        let days = missing_days(&[7], &counts, &absent, 100);
        assert_eq!(days[..2], [(0, 98), (0, 96)]);
        assert_eq!(
            path("BTCUSDT", 20_803),
            "/data/futures/um/daily/klines/BTCUSDT/1m/BTCUSDT-1m-2026-12-16.zip"
        );
    }
}
