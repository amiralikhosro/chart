//! `TimescaleDB` persistence (runtime-checked queries; no DB needed at compile time).

use anyhow::Result;
use sqlx::PgPool;

use crate::aggregate::{Derived, Seed};
use crate::binance::{Bar, SymbolMeta};
use crate::providers::LISTED_EXCHANGES;
use crate::universe::{Stats, Tier};
use crate::venue::Venue;

#[derive(Debug, Clone, Copy)]
pub enum Table {
    Second,
    Minute,
    Day,
}

impl Table {
    pub fn name(self) -> &'static str {
        match self {
            Self::Second => "market.bars_1s",
            Self::Minute => "market.bars_1m",
            Self::Day => "market.bars_1d",
        }
    }
    /// Key used in `market.backfill_state`.
    pub fn key(self) -> &'static str {
        match self {
            Self::Second => "bars_1s",
            Self::Minute => "bars_1m",
            Self::Day => "bars_1d",
        }
    }
    pub fn binance_interval(self) -> &'static str {
        match self {
            // 1s is built from trades or tick files; never fetched as venue klines.
            Self::Second => "1s",
            Self::Minute => "1m",
            Self::Day => "1d",
        }
    }
    pub fn step_ms(self) -> i64 {
        match self {
            Self::Second => 1_000,
            Self::Minute => 60_000,
            Self::Day => 86_400_000,
        }
    }
}

pub async fn upsert_symbol(
    pool: &PgPool,
    exchange: &str,
    meta: &SymbolMeta,
    tier: Tier,
    rank: i32,
    timezone: &str,
    asset_class: &str,
) -> Result<i32> {
    let id = sqlx::query_scalar(
        "INSERT INTO market.symbols (ticker, exchange, base, quote, name, price_precision, tier, volume_rank, timezone, asset_class)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (ticker) DO UPDATE
           SET name = EXCLUDED.name, price_precision = EXCLUDED.price_precision,
               tier = EXCLUDED.tier, volume_rank = EXCLUDED.volume_rank, timezone = EXCLUDED.timezone,
               asset_class = EXCLUDED.asset_class
         RETURNING id",
    )
    .bind(format!("{exchange}:{}", meta.symbol))
    .bind(exchange)
    .bind(&meta.base)
    .bind(&meta.quote)
    .bind(if !meta.name.is_empty() {
        meta.name.clone()
    } else if asset_class == "futures" {
        format!("{} / {} perpetual", meta.base, meta.quote)
    } else {
        format!("{} / {}", meta.base, meta.quote)
    })
    .bind(i16::from(meta.precision))
    .bind(tier.as_str())
    .bind(rank)
    .bind(timezone)
    .bind(asset_class)
    .fetch_one(pool)
    .await?;
    Ok(id)
}

/// Last successfully tracked symbol, used when a venue's REST universe is unreachable
/// (geo-block, timeout) so live streams — including 1s trade bars — can still start.
#[derive(Debug, Clone)]
pub struct CachedSymbol {
    pub id: i32,
    pub ticker: String,
    pub base: String,
    pub quote: String,
    pub tier: Tier,
}

impl CachedSymbol {
    /// Our symbol (`BTCUSDT`, `BTCUSDT.P`, `AAPL`) from the stored ticker.
    #[must_use]
    pub fn symbol(&self) -> &str {
        self.ticker
            .split_once(':')
            .map_or(self.ticker.as_str(), |(_, s)| s)
    }
}

/// Tracks known symbols again (those of a pinned list).
pub async fn track(pool: &PgPool, tickers: &[String]) -> Result<u64> {
    let done = sqlx::query(
        "UPDATE market.symbols SET tier = 'top' WHERE ticker = ANY($1) AND tier IS NULL",
    )
    .bind(tickers)
    .execute(pool)
    .await?;
    Ok(done.rows_affected())
}

/// Tracked symbols of a venue, volume-ranked. Listed markets span several exchanges.
pub async fn load_tracked(pool: &PgPool, venue: Venue) -> Result<Vec<CachedSymbol>> {
    let rows = if venue == Venue::Yahoo {
        sqlx::query_as::<_, CachedRow>(
            "SELECT id, ticker, base, quote, tier
             FROM market.symbols
             WHERE exchange = ANY($1) AND tier IS NOT NULL
             ORDER BY volume_rank NULLS LAST, ticker",
        )
        .bind(
            LISTED_EXCHANGES
                .iter()
                .map(|e| (*e).to_owned())
                .collect::<Vec<_>>(),
        )
        .fetch_all(pool)
        .await?
    } else {
        sqlx::query_as::<_, CachedRow>(
            "SELECT id, ticker, base, quote, tier
             FROM market.symbols
             WHERE exchange = $1 AND asset_class = $2 AND tier IS NOT NULL
             ORDER BY volume_rank NULLS LAST, ticker",
        )
        .bind(venue.exchange())
        .bind(venue.asset_class())
        .fetch_all(pool)
        .await?
    };
    Ok(rows
        .into_iter()
        .filter_map(CachedRow::into_cached)
        .collect())
}

#[derive(sqlx::FromRow)]
struct CachedRow {
    id: i32,
    ticker: String,
    base: String,
    quote: String,
    tier: Option<String>,
}

impl CachedRow {
    fn into_cached(self) -> Option<CachedSymbol> {
        let tier = match self.tier.as_deref() {
            Some("top") => Tier::Top,
            Some("standard") => Tier::Standard,
            _ => return None,
        };
        Some(CachedSymbol {
            id: self.id,
            ticker: self.ticker,
            base: self.base,
            quote: self.quote,
            tier,
        })
    }
}

/// Listed-market symbols (stocks, ETFs, forex, indices, commodities) live on several exchanges.
/// Anything on those exchanges that this pass did not select leaves the universe.
pub async fn untrack_exchanges(pool: &PgPool, exchanges: &[&str], tracked: &[i32]) -> Result<u64> {
    let owned: Vec<String> = exchanges.iter().map(|e| (*e).to_owned()).collect();
    let r = sqlx::query(
        "UPDATE market.symbols SET tier = NULL, volume_rank = NULL
         WHERE exchange = ANY($1) AND tier IS NOT NULL AND id <> ALL($2)",
    )
    .bind(&owned)
    .bind(tracked)
    .execute(pool)
    .await?;
    Ok(r.rows_affected())
}

/// Symbols of `exchange` not in `tracked` stop being tracked (and leave the screener).
/// Untracks the venue's symbols that are no longer selected. Spot and perpetuals of one
/// exchange are separate universes (`asset_class`), so neither untracks the other.
pub async fn untrack_others(
    pool: &PgPool,
    exchange: &str,
    asset_class: &str,
    tracked: &[i32],
) -> Result<u64> {
    let r = sqlx::query(
        "UPDATE market.symbols SET tier = NULL, volume_rank = NULL
         WHERE exchange = $1 AND asset_class = $2 AND tier IS NOT NULL AND id <> ALL($3)",
    )
    .bind(exchange)
    .bind(asset_class)
    .bind(tracked)
    .execute(pool)
    .await?;
    Ok(r.rows_affected())
}

/// Batch upsert of the latest 24h stats.
pub async fn upsert_stats(pool: &PgPool, rows: &[(i32, Stats)]) -> Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let col = |f: fn(&Stats) -> f64| rows.iter().map(|(_, s)| f(s)).collect::<Vec<_>>();
    sqlx::query(
        "INSERT INTO market.symbol_stats
           (symbol_id, price, open_24h, high_24h, low_24h, volume_24h, quote_volume_24h, change_pct_24h, updated_at)
         SELECT u.id, u.p, u.o, u.h, u.l, u.v, u.q, u.c, now()
         FROM UNNEST($1::int[], $2::float8[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::float8[])
           AS u(id, p, o, h, l, v, q, c)
         ON CONFLICT (symbol_id) DO UPDATE
           SET price = EXCLUDED.price, open_24h = EXCLUDED.open_24h, high_24h = EXCLUDED.high_24h,
               low_24h = EXCLUDED.low_24h, volume_24h = EXCLUDED.volume_24h,
               quote_volume_24h = EXCLUDED.quote_volume_24h, change_pct_24h = EXCLUDED.change_pct_24h,
               updated_at = now()",
    )
    .bind(rows.iter().map(|(id, _)| *id).collect::<Vec<_>>())
    .bind(col(|s| s.price))
    .bind(col(|s| s.open))
    .bind(col(|s| s.high))
    .bind(col(|s| s.low))
    .bind(col(|s| s.volume))
    .bind(col(|s| s.quote_volume))
    .bind(col(Stats::change_pct))
    .execute(pool)
    .await?;
    Ok(())
}

/// Funding of perpetuals onto their stats rows (written first by [`upsert_stats`]).
pub async fn update_funding(pool: &PgPool, rows: &[(i32, crate::venue::Funding)]) -> Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "UPDATE market.symbol_stats s
         SET funding_rate = u.r,
             next_funding_at = CASE WHEN u.n IS NULL THEN NULL
                                    ELSE to_timestamp(u.n::double precision / 1000) END
         FROM UNNEST($1::int[], $2::float8[], $3::bigint[]) AS u(id, r, n)
         WHERE s.symbol_id = u.id",
    )
    .bind(rows.iter().map(|(id, _)| *id).collect::<Vec<_>>())
    .bind(rows.iter().map(|(_, f)| f.rate).collect::<Vec<_>>())
    .bind(rows.iter().map(|(_, f)| f.next_ms).collect::<Vec<_>>())
    .execute(pool)
    .await?;
    Ok(())
}

/// Whether a written bar is the source's last word on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Version {
    /// Finished and as published by the venue: replaces whatever is stored.
    Settled,
    /// A snapshot of a bar that may still change (or was built from trades or quotes): never
    /// replaces one that has seen more volume, so backfill and live writes can race.
    Open,
}

impl Version {
    /// The upsert condition under which a new row replaces the stored one.
    fn wins(self, t: &str) -> String {
        match self {
            Self::Settled => "true".into(),
            Self::Open => format!("EXCLUDED.volume >= {t}.volume"),
        }
    }
}

/// Writes bars of many symbols in one statement. Rows already stored as they are get
/// filtered out first: even a refused `ON CONFLICT` update locks, and so writes, its row.
/// At most one row per (symbol, time): callers dedupe.
pub async fn upsert_bars_multi(
    pool: &PgPool,
    table: Table,
    rows: &[(i32, Bar)],
    version: Version,
) -> Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let t = table.name();
    let wins = version.wins(t);
    let sql = format!(
        "INSERT INTO {t} (symbol_id, ts, open, high, low, close, volume)
         SELECT u.id, to_timestamp(u.t::double precision), u.o, u.h, u.l, u.c, u.v
         FROM UNNEST($1::int[], $2::bigint[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[])
           AS u(id, t, o, h, l, c, v)
         WHERE (SELECT (b.open, b.high, b.low, b.close, b.volume) = (u.o, u.h, u.l, u.c, u.v)
                FROM {t} b
                WHERE b.symbol_id = u.id AND b.ts = to_timestamp(u.t::double precision)) IS NOT TRUE
         ON CONFLICT (symbol_id, ts) DO UPDATE
           SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
               close = EXCLUDED.close, volume = EXCLUDED.volume
           WHERE {wins}"
    );
    let col = |f: fn(&Bar) -> f64| rows.iter().map(|(_, b)| f(b)).collect::<Vec<_>>();
    sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(rows.iter().map(|(id, _)| *id).collect::<Vec<_>>())
        .bind(rows.iter().map(|(_, b)| b.time).collect::<Vec<_>>())
        .bind(col(|b| b.open))
        .bind(col(|b| b.high))
        .bind(col(|b| b.low))
        .bind(col(|b| b.close))
        .bind(col(|b| b.volume))
        .execute(pool)
        .await?;
    Ok(())
}

/// Seeds for derived buckets: aggregates the stored source bars in `[start, boundary)`
/// for each `(symbol, interval, boundary)`. One query per source table.
/// LATERAL keeps this one index range scan per key: as a plain join + GROUP BY the planner
/// hash-joins whole chunks and spills gigabytes of temp files to disk.
pub async fn seeds(
    pool: &PgPool,
    table: Table,
    keys: &[(i32, Derived, i64)],
) -> Result<Vec<(i32, Derived, Seed)>> {
    if keys.is_empty() {
        return Ok(Vec::new());
    }
    let t = table.name();
    let sql = format!(
        "SELECT u.k::int, a.*
         FROM UNNEST($1::int[], $2::bigint[], $3::bigint[]) WITH ORDINALITY AS u(id, s, e, k)
         CROSS JOIN LATERAL (
           SELECT first(b.open, b.ts), max(b.high), min(b.low), last(b.close, b.ts), sum(b.volume)
           FROM {t} b
           WHERE b.symbol_id = u.id
             AND b.ts >= to_timestamp(u.s::double precision) AND b.ts < to_timestamp(u.e::double precision)
           HAVING count(*) > 0
         ) a"
    );
    let starts: Vec<i64> = keys
        .iter()
        .map(|(_, iv, boundary)| iv.bucket(*boundary))
        .collect();
    let rows: Vec<(i32, f64, f64, f64, f64, f64)> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(keys.iter().map(|k| k.0).collect::<Vec<_>>())
        .bind(&starts)
        .bind(keys.iter().map(|k| k.2).collect::<Vec<_>>())
        .fetch_all(pool)
        .await?;
    let mut out: Vec<(i32, Derived, Seed)> = keys
        .iter()
        .zip(&starts)
        .map(|(&(id, iv, boundary), &start)| {
            (
                id,
                iv,
                Seed {
                    start,
                    boundary,
                    agg: None,
                },
            )
        })
        .collect();
    for (k, open, high, low, close, volume) in rows {
        // ORDINALITY is 1-based.
        if let Some(slot) = usize::try_from(k - 1).ok().and_then(|i| out.get_mut(i)) {
            let start = slot.2.start;
            slot.2.agg = Some(Bar {
                time: start,
                open,
                high,
                low,
                close,
                volume,
            });
        }
    }
    Ok(out)
}

/// Batch upsert of one symbol's bars.
pub async fn upsert_bars(
    pool: &PgPool,
    table: Table,
    symbol_id: i32,
    bars: &[Bar],
    version: Version,
) -> Result<()> {
    let rows: Vec<(i32, Bar)> = bars.iter().map(|&b| (symbol_id, b)).collect();
    upsert_bars_multi(pool, table, &rows, version).await
}

/// The 1m rows of `[from, to)` as one bar starting at `from`. The volume is at least that of a
/// stored 1D row there, so the bar passes the volume guard of [`upsert_bars_multi`].
pub async fn minutes_as_bar(
    pool: &PgPool,
    symbol_id: i32,
    from: i64,
    to: i64,
) -> Result<Option<Bar>> {
    let row: Option<(f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT first(open, ts), max(high), min(low), last(close, ts),
                greatest(sum(volume), CASE WHEN $3 - $2 = 86400 THEN
                  (SELECT volume FROM market.bars_1d
                   WHERE symbol_id = $1 AND ts = to_timestamp($2::double precision)) END)
         FROM market.bars_1m
         WHERE symbol_id = $1 AND ts >= to_timestamp($2::double precision)
           AND ts < to_timestamp($3::double precision)
         HAVING count(*) > 0",
    )
    .bind(symbol_id)
    .bind(from)
    .bind(to)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(|(open, high, low, close, volume)| Bar {
        time: from,
        open,
        high,
        low,
        close,
        volume,
    }))
}

/// Rebuilds a stored day from its minutes, unless it has seen more volume than they have: then
/// some of them are still missing.
pub async fn day_from_minutes(pool: &PgPool, symbol_id: i32, day: i64) -> Result<()> {
    sqlx::query(
        "INSERT INTO market.bars_1d AS d (symbol_id, ts, open, high, low, close, volume)
         SELECT $1, to_timestamp($2::float8),
                first(open, ts), max(high), min(low), last(close, ts), sum(volume)
         FROM market.bars_1m
         WHERE symbol_id = $1 AND ts >= to_timestamp($2::float8)
           AND ts < to_timestamp($2::float8) + interval '1 day'
         HAVING count(*) > 0
         ON CONFLICT (symbol_id, ts) DO UPDATE
           SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
               close = EXCLUDED.close, volume = EXCLUDED.volume
           -- The same ticks add up differently in another order.
           WHERE EXCLUDED.volume >= d.volume * (1 - 1e-9)",
    )
    .bind(symbol_id)
    .bind(day)
    .execute(pool)
    .await?;
    Ok(())
}

/// The stored bar that starts at `time`.
pub async fn bar_at(pool: &PgPool, table: Table, symbol_id: i32, time: i64) -> Result<Option<Bar>> {
    let sql = format!(
        "SELECT open, high, low, close, volume FROM {}
         WHERE symbol_id = $1 AND ts = to_timestamp($2::double precision)",
        table.name()
    );
    let row: Option<(f64, f64, f64, f64, f64)> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(symbol_id)
        .bind(time)
        .fetch_optional(pool)
        .await?;
    Ok(row.map(|(open, high, low, close, volume)| Bar {
        time,
        open,
        high,
        low,
        close,
        volume,
    }))
}

/// UTC days (since the epoch) of the last `days` already replaced by the archive's file.
pub async fn archived_days(
    pool: &PgPool,
    ids: &[i32],
    days: i64,
) -> Result<std::collections::HashSet<(i32, i64)>> {
    let rows: Vec<(i32, i64)> = sqlx::query_as(
        "SELECT symbol_id, extract(epoch FROM day)::bigint / 86400
         FROM market.archive_days
         WHERE symbol_id = ANY($1) AND day > current_date - $2",
    )
    .bind(ids)
    .bind(i32::try_from(days)? + 1)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().collect())
}

pub async fn set_archived(pool: &PgPool, symbol_id: i32, day: i64) -> Result<()> {
    sqlx::query(
        "INSERT INTO market.archive_days (symbol_id, day)
         VALUES ($1, date '1970-01-01' + $2) ON CONFLICT DO NOTHING",
    )
    .bind(symbol_id)
    .bind(i32::try_from(day)?)
    .execute(pool)
    .await?;
    Ok(())
}

/// 24h stats from stored 1m bars, for venues without a ticker endpoint.
pub async fn stats_from_minutes(pool: &PgPool, ids: &[i32]) -> Result<Vec<(i32, Stats)>> {
    let rows: Vec<(i32, f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT symbol_id, last(close, ts), first(open, ts), max(high), min(low), sum(volume)
         FROM market.bars_1m
         WHERE symbol_id = ANY($1) AND ts > now() - INTERVAL '24 hours'
         GROUP BY symbol_id",
    )
    .bind(ids)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, price, open, high, low, volume)| {
            let stats = Stats {
                price,
                open,
                high,
                low,
                volume,
                quote_volume: volume * price,
            };
            (id, stats)
        })
        .collect())
}

/// UTC hours (UNIX seconds) in which a symbol has 1s bars from tick files. Bars built from
/// live quotes have no volume and don't count.
pub async fn stored_second_hours(pool: &PgPool, symbol_id: i32) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT DISTINCT extract(epoch FROM time_bucket('1 hour', ts))::bigint
         FROM market.bars_1s WHERE symbol_id = $1 AND volume > 0",
    )
    .bind(symbol_id)
    .fetch_all(pool)
    .await?)
}

/// Open time (UNIX seconds) of the newest bar backfill has confirmed contiguous history through.
pub async fn backfilled_through(
    pool: &PgPool,
    table: Table,
    symbol_id: i32,
) -> Result<Option<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT extract(epoch FROM through_ts)::bigint FROM market.backfill_state
         WHERE symbol_id = $1 AND base_table = $2",
    )
    .bind(symbol_id)
    .bind(table.key())
    .fetch_optional(pool)
    .await?)
}

/// Open time of the bar just before the first hole in `[from, to]` (step = expected
/// spacing). `None` when the range is empty or contiguous. Used to rewind
/// `backfill_state` after downtime so a `through_ts` that jumped past missing venue
/// pages is pulled back and the gap is re-fetched.
pub async fn first_gap_before(
    pool: &PgPool,
    table: Table,
    symbol_id: i32,
    from: i64,
    to: i64,
    step_secs: i64,
) -> Result<Option<i64>> {
    let t = table.name();
    let sql = format!(
        "SELECT extract(epoch FROM prev_ts)::bigint FROM (
           SELECT ts, lag(ts) OVER (ORDER BY ts) AS prev_ts
           FROM {t}
           WHERE symbol_id = $1
             AND ts >= to_timestamp($2::double precision)
             AND ts <= to_timestamp($3::double precision)
         ) s
         WHERE prev_ts IS NOT NULL
           AND extract(epoch FROM ts) - extract(epoch FROM prev_ts) > $4::double precision
         ORDER BY prev_ts
         LIMIT 1"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(symbol_id)
        .bind(from)
        .bind(to)
        .bind(step_secs)
        .fetch_optional(pool)
        .await?)
}

pub async fn set_backfilled_through(
    pool: &PgPool,
    table: Table,
    symbol_id: i32,
    time: i64,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO market.backfill_state (symbol_id, base_table, through_ts)
         VALUES ($1, $2, to_timestamp($3::double precision))
         ON CONFLICT (symbol_id, base_table) DO UPDATE
           SET through_ts = EXCLUDED.through_ts, updated_at = now()",
    )
    .bind(symbol_id)
    .bind(table.key())
    .bind(time)
    .execute(pool)
    .await?;
    Ok(())
}
