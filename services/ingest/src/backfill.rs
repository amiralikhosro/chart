//! Gap-filling backfill: from the last bar backfill confirmed (re-fetching it, since it may
//! have been in progress) up to now, or `days` back on first run. Progress is persisted per
//! page so an interrupted backfill resumes instead of leaving a hole.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Result;
use sqlx::PgPool;

use crate::Instrument;
use crate::binance::Rest;
use crate::store::{self, Table};

static RUNNING: AtomicBool = AtomicBool::new(false);
/// A reconnect happened during a pass; symbols the pass already finished need another one.
static RERUN: AtomicBool = AtomicBool::new(false);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

pub async fn instrument(
    rest: &Rest,
    pool: &PgPool,
    inst: &Instrument,
    table: Table,
    days: i64,
) -> Result<usize> {
    let mut start = match store::backfilled_through(pool, table, inst.id).await? {
        Some(t) => t * 1000,
        None => now_ms() - days * 86_400_000,
    };
    let mut total = 0;
    loop {
        let bars = rest
            .klines(&inst.symbol, table.binance_interval(), start)
            .await?;
        let Some(last) = bars.last() else { break };
        let next = last.time * 1000 + table.step_ms();
        store::upsert_bars(pool, table, inst.id, &bars).await?;
        store::set_backfilled_through(pool, table, inst.id, last.time).await?;
        total += bars.len();
        if bars.len() < 1000 {
            break;
        }
        start = next;
    }
    Ok(total)
}

/// Backfill every instrument (daily first: it is cheap and makes 1D/1W/1M usable at once).
/// A call made while a pass is running queues exactly one follow-up pass instead of
/// overlapping it, so gaps from a reconnect mid-pass are still filled.
pub async fn all(
    rest: &Rest,
    pool: &PgPool,
    insts: &[Instrument],
    minute_days: i64,
    day_days: i64,
) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        RERUN.store(true, Ordering::SeqCst);
        tracing::info!("backfill running; queued a follow-up pass");
        return;
    }
    loop {
        for (table, days) in [(Table::Day, day_days), (Table::Minute, minute_days)] {
            for inst in insts {
                match instrument(rest, pool, inst, table, days).await {
                    Ok(n) => {
                        tracing::info!(ticker = %inst.ticker, table = table.name(), bars = n, "backfilled");
                    }
                    Err(e) => tracing::error!(ticker = %inst.ticker, error = %e, "backfill failed"),
                }
            }
        }
        if !RERUN.swap(false, Ordering::SeqCst) {
            break;
        }
    }
    RUNNING.store(false, Ordering::SeqCst);
}
