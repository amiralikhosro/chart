//! `TimescaleDB` persistence (runtime-checked queries; no DB needed at compile time).

use anyhow::Result;
use sqlx::PgPool;

use crate::binance::{Bar, SymbolMeta};

#[derive(Debug, Clone, Copy)]
pub enum Table {
    Minute,
    Day,
}

impl Table {
    pub fn name(self) -> &'static str {
        match self {
            Self::Minute => "market.bars_1m",
            Self::Day => "market.bars_1d",
        }
    }
    /// Key used in `market.backfill_state`.
    pub fn key(self) -> &'static str {
        match self {
            Self::Minute => "bars_1m",
            Self::Day => "bars_1d",
        }
    }
    pub fn binance_interval(self) -> &'static str {
        match self {
            Self::Minute => "1m",
            Self::Day => "1d",
        }
    }
    pub fn step_ms(self) -> i64 {
        match self {
            Self::Minute => 60_000,
            Self::Day => 86_400_000,
        }
    }
}

pub async fn upsert_symbol(pool: &PgPool, exchange: &str, meta: &SymbolMeta) -> Result<i32> {
    let id = sqlx::query_scalar(
        "INSERT INTO market.symbols (ticker, exchange, base, quote, name, price_precision)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (ticker) DO UPDATE
           SET name = EXCLUDED.name, price_precision = EXCLUDED.price_precision
         RETURNING id",
    )
    .bind(format!("{exchange}:{}", meta.symbol))
    .bind(exchange)
    .bind(&meta.base)
    .bind(&meta.quote)
    .bind(format!("{} / {}", meta.base, meta.quote))
    .bind(i16::from(meta.precision))
    .fetch_one(pool)
    .await?;
    Ok(id)
}

/// Batch upsert. The `volume >=` guard keeps a newer snapshot of a forming bar from
/// being overwritten by an older one (backfill and live stream race on the latest bar).
pub async fn upsert_bars(pool: &PgPool, table: Table, symbol_id: i32, bars: &[Bar]) -> Result<()> {
    if bars.is_empty() {
        return Ok(());
    }
    let t = table.name();
    let sql = format!(
        "INSERT INTO {t} (symbol_id, ts, open, high, low, close, volume)
         SELECT $1, to_timestamp(u.t::double precision), u.o, u.h, u.l, u.c, u.v
         FROM UNNEST($2::bigint[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[])
           AS u(t, o, h, l, c, v)
         ON CONFLICT (symbol_id, ts) DO UPDATE
           SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
               close = EXCLUDED.close, volume = EXCLUDED.volume
           WHERE EXCLUDED.volume >= {t}.volume"
    );
    // Table names come from the `Table` enum, never from input.
    sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(symbol_id)
        .bind(bars.iter().map(|b| b.time).collect::<Vec<_>>())
        .bind(bars.iter().map(|b| b.open).collect::<Vec<_>>())
        .bind(bars.iter().map(|b| b.high).collect::<Vec<_>>())
        .bind(bars.iter().map(|b| b.low).collect::<Vec<_>>())
        .bind(bars.iter().map(|b| b.close).collect::<Vec<_>>())
        .bind(bars.iter().map(|b| b.volume).collect::<Vec<_>>())
        .execute(pool)
        .await?;
    Ok(())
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
