//! Gap-filling backfill: from the last bar backfill confirmed (re-fetching it, since it may
//! have been in progress) up to now, or `days` back on first run. Progress is persisted per
//! page so an interrupted backfill resumes instead of leaving a hole. Before each pass,
//! recent history is scanned for holes so a `through_ts` that jumped past empty venue
//! windows (or a failed page) is rewound and the gap is filled from the exchange again.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Result;
use futures_util::StreamExt;
use sqlx::PgPool;
use tokio::sync::mpsc;

use crate::Instrument;
use crate::binance::Rest;
use crate::store::{self, Table, Version};
use crate::venue::Venue;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn now_secs() -> i64 {
    now_ms() / 1000
}

/// How far behind `through_ts` to scan for holes left by skipped empty REST windows.
const REPAIR_LOOKBACK_SECS: i64 = 2 * 86_400;

/// Pull `through_ts` back to just before the first hole so the next page loop re-fetches it.
async fn rewind_through_if_gapped(pool: &PgPool, table: Table, inst: &Instrument) -> Result<()> {
    let step = table.step_ms() / 1000;
    let Some(through) = store::backfilled_through(pool, table, inst.id).await? else {
        return Ok(());
    };
    let from = (through - REPAIR_LOOKBACK_SECS).max(0);
    let Some(before_gap) =
        store::first_gap_before(pool, table, inst.id, from, through + step, step).await?
    else {
        return Ok(());
    };
    if before_gap < through {
        store::set_backfilled_through(pool, table, inst.id, before_gap).await?;
        tracing::warn!(
            ticker = %inst.ticker,
            table = table.name(),
            through,
            rewind_to = before_gap,
            "rewound backfill past hole; re-fetching from exchange"
        );
    }
    Ok(())
}

pub async fn instrument(
    rest: &Rest,
    pool: &PgPool,
    inst: &Instrument,
    table: Table,
    days: i64,
) -> Result<usize> {
    // Repair first: downtime + empty venue pages can leave `through_ts` past a hole.
    // Listed markets close every night: each would look like one.
    if inst.venue != Venue::Yahoo {
        rewind_through_if_gapped(pool, table, inst).await?;
    }
    let mut start = match store::backfilled_through(pool, table, inst.id).await? {
        Some(t) => t * 1000,
        None => now_ms() - days * 86_400_000,
    };
    let mut total = 0;
    loop {
        // Bars that ended before the request are final; the last one may still be forming.
        let settled = now_secs() - inst.venue.settles_after() - table.step_ms() / 1000;
        let (bars, next) = inst.venue.klines(rest, &inst.native, table, start).await?;
        if let Some(last) = bars.last() {
            let (done, open) = bars.split_at(bars.partition_point(|b| b.time <= settled));
            store::upsert_bars(pool, table, inst.id, done, Version::Settled).await?;
            store::upsert_bars(pool, table, inst.id, open, Version::Open).await?;
            store::set_backfilled_through(pool, table, inst.id, last.time).await?;
            total += bars.len();
        }
        match next {
            Some(n) if n > start => start = n,
            _ => break,
        }
        // Caught up with wall clock.
        if start / 1000 >= now_secs() {
            break;
        }
    }
    Ok(total)
}

/// The venue refuses this location altogether (Binance 451, Bybit's `CloudFront` 403): every
/// symbol would fail the same way and retrying cannot help.
fn location_blocked(e: &anyhow::Error) -> bool {
    let text = e.to_string();
    text.contains("-> 451")
        || (text.contains("-> 403") && text.contains("block access from your country"))
}

/// Symbols backfilled concurrently per group (the REST client caps requests globally).
const CONCURRENCY: usize = 6;

/// Retries of a backfill pass that had failures before its coverage is reported anyway.
const MAX_FAILED_PASSES: u32 = 5;
const RETRY_AFTER: std::time::Duration = std::time::Duration::from_secs(30);

/// Backfills one connection group's instruments. A trigger while a pass is running queues
/// exactly one follow-up pass instead of overlapping it, so a gap from a reconnect mid-pass
/// is still filled. After each completed pass it reports the newest trigger that pass
/// covers, so the stream knows when history is contiguous again.
pub struct Backfiller {
    pub rest: Arc<Rest>,
    pub pool: PgPool,
    pub insts: Vec<Instrument>,
    pub day_days: i64,
    running: AtomicBool,
    rerun: AtomicBool,
    requested: AtomicU64,
    done: mpsc::UnboundedSender<u64>,
}

impl Backfiller {
    pub fn new(
        rest: Arc<Rest>,
        pool: PgPool,
        insts: Vec<Instrument>,
        day_days: i64,
    ) -> (Arc<Self>, mpsc::UnboundedReceiver<u64>) {
        let (done, rx) = mpsc::unbounded_channel();
        let b = Self {
            rest,
            pool,
            insts,
            day_days,
            running: AtomicBool::new(false),
            rerun: AtomicBool::new(false),
            requested: AtomicU64::new(0),
            done,
        };
        (Arc::new(b), rx)
    }

    /// Request a pass; returns the trigger number a completion must reach to cover it.
    pub fn trigger(self: &Arc<Self>) -> u64 {
        let n = self.requested.fetch_add(1, Ordering::SeqCst) + 1;
        // Flag first, then claim: a pass that is just finishing either sees the flag or
        // has already released `running` for us to claim.
        self.rerun.store(true, Ordering::SeqCst);
        if !self.running.swap(true, Ordering::SeqCst) {
            self.rerun.store(false, Ordering::SeqCst); // the new pass covers it
            let me = self.clone();
            tokio::spawn(async move { me.run().await });
        }
        n
    }

    async fn run(&self) {
        loop {
            self.passes().await;
            self.running.store(false, Ordering::SeqCst);
            // A trigger between the last rerun check and releasing `running` lands here.
            if !self.rerun.swap(false, Ordering::SeqCst)
                || self.running.swap(true, Ordering::SeqCst)
            {
                break;
            }
        }
    }

    async fn passes(&self) {
        let mut failed_passes = 0;
        loop {
            let covers = self.requested.load(Ordering::SeqCst);
            let mut failures = 0;
            let started = std::time::Instant::now();
            let mut bars = 0;
            let blocked = Arc::new(AtomicBool::new(false));
            // Daily first: cheap, and makes 1D/1W/1M usable at once.
            for table in [Table::Day, Table::Minute] {
                // Owned clones: borrowed items make the spawned future's closure
                // higher-ranked, which `tokio::spawn` can't prove Send for.
                let (rest, pool, day_days) = (self.rest.clone(), self.pool.clone(), self.day_days);
                let stop = blocked.clone();
                let results: Vec<_> = futures_util::stream::iter(self.insts.clone())
                    .map(move |inst| {
                        let (rest, pool, stop) = (rest.clone(), pool.clone(), stop.clone());
                        async move {
                            if stop.load(Ordering::SeqCst) {
                                return (inst, Ok(0));
                            }
                            let days = match table {
                                Table::Day => day_days,
                                Table::Minute => inst.minute_days,
                                Table::Second => 0, // 1s is trade-built; never REST-backfilled
                            };
                            let r = instrument(&rest, &pool, &inst, table, days).await;
                            if let Err(e) = &r
                                && location_blocked(e)
                            {
                                if !stop.swap(true, Ordering::SeqCst) {
                                    tracing::warn!(ticker = %inst.ticker, error = %e, "venue blocks this location; history backfill skipped, live streams continue");
                                }
                                return (inst, Ok(0));
                            }
                            (inst, r)
                        }
                    })
                    .buffer_unordered(CONCURRENCY)
                    .collect()
                    .await;
                for (inst, r) in results {
                    match r {
                        Ok(n) => bars += n,
                        Err(e) => {
                            failures += 1;
                            tracing::error!(ticker = %inst.ticker, table = table.name(), error = %e, "backfill failed");
                        }
                    }
                }
            }
            tracing::info!(
                symbols = self.insts.len(),
                bars,
                secs = started.elapsed().as_secs(),
                "backfill pass done"
            );
            // A pass with failures (rate limit, timeout) leaves holes: derived intervals seeded
            // from it would be wrong until the bucket ends. Retry a few times first; a symbol
            // that keeps failing (delisted) mustn't block its whole group forever, though.
            if failures > 0 && failed_passes < MAX_FAILED_PASSES {
                failed_passes += 1;
                tracing::warn!(
                    failures,
                    attempt = failed_passes,
                    "backfill incomplete; retrying"
                );
                tokio::time::sleep(RETRY_AFTER).await;
                continue;
            }
            if failures > 0 {
                tracing::warn!(failures, "backfill still incomplete; seeding anyway");
            }
            failed_passes = 0;
            let _ = self.done.send(covers);
            if !self.rerun.swap(false, Ordering::SeqCst) {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::location_blocked;

    #[test]
    fn only_geo_blocks_stop_a_backfill() {
        let blocked = |m: &'static str| location_blocked(&anyhow::anyhow!(m));
        assert!(blocked(
            "GET https://x -> 451 Unavailable For Legal Reasons: {}"
        ));
        assert!(blocked(
            "GET https://x -> 403 Forbidden: configured to block access from your country"
        ));
        assert!(!blocked("GET https://x -> 403 Forbidden: bad signature"));
        assert!(!blocked("GET https://x -> 500 Internal Server Error"));
    }
}
