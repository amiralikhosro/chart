//! Gap-filling backfill: from the last bar backfill confirmed (re-fetching it, since it may
//! have been in progress) up to now, or `days` back on first run. Progress is persisted per
//! page so an interrupted backfill resumes instead of leaving a hole. Before each pass,
//! recent history is scanned for holes so a `through_ts` that jumped past empty venue
//! windows (or a failed page) is rewound and the gap is filled from the exchange again.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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

/// Quick retries of what failed in a pass, before the pass is reported without it.
const MAX_FAILED_PASSES: u32 = 5;
const RETRY_AFTER: Duration = Duration::from_secs(30);
/// What still fails then is tried again at this pace. Venues without a stream never reconnect,
/// so nothing else would ask for it before a restart.
const RETRY_LATER: Duration = Duration::from_secs(600);

/// One symbol's minutes or days.
type Part = (Instrument, Table);

/// What a pass tells its stream. `covers`: the newest trigger the history reaches up to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Progress {
    /// This symbol's 1m (or 1D) history is complete.
    Ready {
        covers: u64,
        id: i32,
        is_minute: bool,
    },
    /// The pass is over. Symbols not reported ready failed and are tried again later.
    Done { covers: u64 },
}

/// Backfills one connection group's instruments. A trigger while a pass is running queues
/// exactly one follow-up pass instead of overlapping it, so a gap from a reconnect mid-pass
/// is still filled.
pub struct Backfiller {
    pub rest: Arc<Rest>,
    pub pool: PgPool,
    pub insts: Vec<Instrument>,
    pub day_days: i64,
    running: AtomicBool,
    rerun: AtomicBool,
    /// Wakes a pass that waits to retry.
    triggered: tokio::sync::Notify,
    requested: AtomicU64,
    progress: mpsc::UnboundedSender<Progress>,
}

impl Backfiller {
    pub fn new(
        rest: Arc<Rest>,
        pool: PgPool,
        insts: Vec<Instrument>,
        day_days: i64,
    ) -> (Arc<Self>, mpsc::UnboundedReceiver<Progress>) {
        let (progress, rx) = mpsc::unbounded_channel();
        let b = Self {
            rest,
            pool,
            insts,
            day_days,
            running: AtomicBool::new(false),
            rerun: AtomicBool::new(false),
            triggered: tokio::sync::Notify::new(),
            requested: AtomicU64::new(0),
            progress,
        };
        (Arc::new(b), rx)
    }

    /// Request a pass; returns the trigger number a completion must reach to cover it.
    pub fn trigger(self: &Arc<Self>) -> u64 {
        let n = self.requested.fetch_add(1, Ordering::SeqCst) + 1;
        // Flag first, then claim: a pass that is just finishing either sees the flag or
        // has already released `running` for us to claim.
        self.rerun.store(true, Ordering::SeqCst);
        if self.running.swap(true, Ordering::SeqCst) {
            self.triggered.notify_one();
        } else {
            self.rerun.store(false, Ordering::SeqCst); // the new pass covers it
            let me = self.clone();
            tokio::spawn(async move { me.run().await });
        }
        n
    }

    async fn run(&self) {
        loop {
            passes(
                || self.requested.load(Ordering::SeqCst),
                &self.rerun,
                &self.triggered,
                &self.progress,
                |parts, covers| self.pass(parts, covers),
            )
            .await;
            self.running.store(false, Ordering::SeqCst);
            // A trigger between the last rerun check and releasing `running` lands here.
            if !self.rerun.swap(false, Ordering::SeqCst)
                || self.running.swap(true, Ordering::SeqCst)
            {
                break;
            }
        }
    }

    /// Fetches `parts` (None: everything) and returns those that failed.
    async fn pass(&self, parts: Option<Vec<Part>>, covers: u64) -> Vec<Part> {
        // Daily first: cheap, and makes 1D/1W/1M usable at once.
        let parts = parts.unwrap_or_else(|| {
            [Table::Day, Table::Minute]
                .into_iter()
                .flat_map(|t| self.insts.iter().map(move |i| (i.clone(), t)))
                .collect()
        });
        let started = std::time::Instant::now();
        let (total, blocked) = (parts.len(), Arc::new(AtomicBool::new(false)));
        // Owned clones: borrowed items make the spawned future's closure higher-ranked, which
        // `tokio::spawn` can't prove Send for.
        let (rest, pool, day_days) = (self.rest.clone(), self.pool.clone(), self.day_days);
        let progress = self.progress.clone();
        let results: Vec<(Part, Result<usize>)> = futures_util::stream::iter(parts)
            .map(move |(inst, table)| {
                let (rest, pool, stop) = (rest.clone(), pool.clone(), blocked.clone());
                let progress = progress.clone();
                async move {
                    if stop.load(Ordering::SeqCst) {
                        return ((inst, table), Ok(0));
                    }
                    let days = match table {
                        Table::Day => day_days,
                        Table::Minute => inst.minute_days,
                        Table::Second => 0, // 1s is trade-built; never REST-backfilled
                    };
                    let r = instrument(&rest, &pool, &inst, table, days).await;
                    match &r {
                        Ok(_) => {
                            let _ = progress.send(Progress::Ready {
                                covers,
                                id: inst.id,
                                is_minute: matches!(table, Table::Minute),
                            });
                        }
                        Err(e) if location_blocked(e) => {
                            if !stop.swap(true, Ordering::SeqCst) {
                                tracing::warn!(ticker = %inst.ticker, error = %e, "venue blocks this location; history backfill skipped, live streams continue");
                            }
                            return ((inst, table), Ok(0));
                        }
                        Err(e) => {
                            tracing::error!(ticker = %inst.ticker, table = table.name(), error = %e, "backfill failed");
                        }
                    }
                    ((inst, table), r)
                }
            })
            .buffer_unordered(CONCURRENCY)
            .collect()
            .await;
        let bars: usize = results.iter().filter_map(|(_, r)| r.as_ref().ok()).sum();
        let failed: Vec<Part> = results
            .into_iter()
            .filter(|(_, r)| r.is_err())
            .map(|(part, _)| part)
            .collect();
        tracing::info!(
            parts = total,
            failed = failed.len(),
            bars,
            secs = started.elapsed().as_secs(),
            "backfill pass done"
        );
        failed
    }
}

/// Runs passes until one is complete and nobody asked for another. `pass` gets the parts to
/// fetch (None: all) and returns those that failed.
async fn passes<P, F: Future<Output = Vec<P>>>(
    requested: impl Fn() -> u64,
    rerun: &AtomicBool,
    triggered: &tokio::sync::Notify,
    progress: &mpsc::UnboundedSender<Progress>,
    pass: impl Fn(Option<Vec<P>>, u64) -> F,
) {
    let mut covers = requested();
    let mut todo = None;
    let mut attempt = 0;
    loop {
        let failed = pass(todo.take(), covers).await;
        // Derived intervals made of a holed history would be wrong until their bucket ends:
        // retry before reporting. But a symbol that keeps failing (delisted) mustn't hold up
        // its whole group.
        if failed.is_empty() || attempt >= MAX_FAILED_PASSES {
            let _ = progress.send(Progress::Done { covers });
        }
        if !failed.is_empty() {
            let wait = if attempt < MAX_FAILED_PASSES {
                RETRY_AFTER
            } else {
                RETRY_LATER
            };
            attempt += 1;
            tracing::warn!(
                failed = failed.len(),
                attempt,
                "backfill incomplete; retrying"
            );
            let _ = tokio::time::timeout(wait, triggered.notified()).await;
        }
        if rerun.swap(false, Ordering::SeqCst) {
            // Everything again, which includes what failed.
            covers = requested();
            attempt = 0;
        } else if failed.is_empty() {
            return;
        } else {
            todo = Some(failed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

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

    #[tokio::test(start_paused = true)]
    async fn what_keeps_failing_is_reported_and_still_retried_until_it_works() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let asked: RefCell<Vec<Option<Vec<i32>>>> = RefCell::default();
        let started = tokio::time::Instant::now();
        passes(
            || 1,
            &AtomicBool::new(false),
            &tokio::sync::Notify::new(),
            &tx,
            |parts, _| {
                asked.borrow_mut().push(parts);
                let failed = if asked.borrow().len() <= 8 {
                    vec![7]
                } else {
                    vec![]
                };
                async move { failed }
            },
        )
        .await;
        let asked = asked.into_inner();
        assert_eq!(asked.len(), 9);
        assert_eq!(asked[0], None);
        assert!(asked[1..].iter().all(|p| p.as_deref() == Some(&[7][..])));
        assert_eq!(started.elapsed(), RETRY_AFTER * 5 + RETRY_LATER * 3);
        assert_eq!(rx.try_recv(), Ok(Progress::Done { covers: 1 }));
    }

    #[tokio::test(start_paused = true)]
    async fn a_trigger_ends_the_wait_and_fetches_everything() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (rerun, triggered) = (AtomicBool::new(true), tokio::sync::Notify::new());
        triggered.notify_one();
        let asked: RefCell<Vec<Option<Vec<i32>>>> = RefCell::default();
        let started = tokio::time::Instant::now();
        passes(
            || 1 + asked.borrow().len() as u64,
            &rerun,
            &triggered,
            &tx,
            |parts, _| {
                asked.borrow_mut().push(parts);
                let failed = if asked.borrow().len() == 1 {
                    vec![7]
                } else {
                    vec![]
                };
                async move { failed }
            },
        )
        .await;
        assert_eq!(asked.into_inner(), [None, None]);
        assert_eq!(started.elapsed(), Duration::ZERO);
        assert_eq!(rx.try_recv(), Ok(Progress::Done { covers: 2 }));
    }
}
