//! Native 1-second bars (`bars_1s`), built from trades alone: no venue kline backs them, so
//! the trade clock opens seconds and the wall clock (or the next trade) closes them.
//! Shared by the kline groups (venues with trades on the same socket) and `trades.rs`.

use std::collections::{HashMap, HashSet};

use sqlx::PgPool;

use crate::binance::Bar;
use crate::live::enqueue_bar;
use crate::outage::{Outage, Publisher};
use crate::store::{self, Table, Version};
use crate::venue::Trade;

pub struct Seconds {
    /// Open bar per symbol.
    open: HashMap<i32, Bar>,
    /// Newest closed bar per symbol: trades arriving just after the close still belong to it.
    last: HashMap<i32, Bar>,
    /// Bars awaiting the DB write, keyed by (symbol, time).
    dirty: HashMap<(i32, i64), Bar>,
    /// Symbols whose open bar changed since the last publish tick.
    touched: HashSet<i32>,
    /// Bars that just closed (published with `closed: true` on the next tick).
    closed: Vec<(i32, Bar)>,
    database: Outage,
}

impl Default for Seconds {
    fn default() -> Self {
        Self {
            open: HashMap::new(),
            last: HashMap::new(),
            dirty: HashMap::new(),
            touched: HashSet::new(),
            closed: Vec::new(),
            database: Outage::database(),
        }
    }
}

impl Seconds {
    /// Forget running bars after a disconnect; unwritten rows are kept.
    pub fn reset(&mut self) {
        self.open.clear();
        self.touched.clear();
        self.closed.clear();
    }

    /// Fold a trade into its second.
    pub fn apply(&mut self, id: i32, t: &Trade) {
        let bucket = t.time_ms.div_euclid(1000);
        let open = self.open.get(&id).copied();
        let next = match open {
            Some(bar) if bar.time == bucket => extend(bar, t),
            Some(bar) if bar.time > bucket => {
                // Late, and a newer second is already running: fix history only.
                // Publishing an older bar would rewind clients.
                if let Some(last) = self.last.get_mut(&id).filter(|b| b.time == bucket) {
                    let close = last.close;
                    *last = Bar {
                        close,
                        ..extend(*last, t)
                    };
                    self.dirty.insert((id, bucket), *last);
                }
                return;
            }
            Some(bar) => {
                self.close(id, bar);
                start(bucket, t)
            }
            None => match self.last.get(&id).copied() {
                // The wall clock closed this second before its last trades arrived.
                Some(last) if last.time == bucket => {
                    self.close(id, extend(last, t));
                    return;
                }
                Some(last) if last.time > bucket => return,
                _ => start(bucket, t),
            },
        };
        self.open.insert(id, next);
        self.dirty.insert((id, next.time), next);
        self.touched.insert(id);
    }

    fn close(&mut self, id: i32, bar: Bar) {
        self.last.insert(id, bar);
        self.dirty.insert((id, bar.time), bar);
        self.closed.push((id, bar));
    }

    /// Close every open bar whose second has passed.
    fn expire(&mut self, now: i64) {
        let expired: Vec<(i32, Bar)> = self
            .open
            .iter()
            .filter(|(_, b)| b.time < now)
            .map(|(&id, &b)| (id, b))
            .collect();
        for (id, bar) in expired {
            self.open.remove(&id);
            self.touched.remove(&id);
            self.close(id, bar);
        }
    }

    pub fn needs_publish(&self) -> bool {
        if !self.touched.is_empty() || !self.closed.is_empty() {
            return true;
        }
        let now = now_secs();
        self.open.values().any(|b| b.time < now)
    }

    /// Publish closed, then open bars, in one Redis pipeline: a round trip per symbol would
    /// stall the caller under load (hundreds of symbols × 10 Hz).
    pub async fn publish(&mut self, redis: &mut Publisher, tickers: &HashMap<i32, String>) {
        self.expire(now_secs());
        let mut pipe = redis::pipe();
        for (id, bar) in self.closed.drain(..) {
            if let Some(ticker) = tickers.get(&id) {
                enqueue_bar(&mut pipe, ticker, "1s", bar, true);
            }
        }
        for id in self.touched.drain() {
            if let (Some(&bar), Some(ticker)) = (self.open.get(&id), tickers.get(&id)) {
                enqueue_bar(&mut pipe, ticker, "1s", bar, false);
            }
        }
        redis.send(&pipe).await;
    }

    /// Write pending bars; rows of a failed batch are retried on the next flush.
    pub async fn flush(&mut self, pool: &PgPool, name: &str) {
        if self.dirty.is_empty() || !self.database.over() {
            return;
        }
        let mut rows: Vec<(i32, Bar)> =
            self.dirty.drain().map(|((id, _), bar)| (id, bar)).collect();
        rows.sort_by_key(|(id, b)| (*id, b.time));
        let written = store::upsert_bars_multi(pool, Table::Second, &rows, Version::Open).await;
        self.database.record(written.is_ok());
        if let Err(e) = written {
            tracing::warn!(group = name, error = %e, rows = rows.len(), "1s batch upsert failed; retrying next flush");
            for (id, bar) in rows {
                self.dirty.entry((id, bar.time)).or_insert(bar);
            }
        }
    }
}

fn start(time: i64, t: &Trade) -> Bar {
    Bar {
        time,
        open: t.price,
        high: t.price,
        low: t.price,
        close: t.price,
        volume: t.qty,
    }
}

fn extend(bar: Bar, t: &Trade) -> Bar {
    Bar {
        high: bar.high.max(t.price),
        low: bar.low.min(t.price),
        close: t.price,
        volume: bar.volume + t.qty,
        ..bar
    }
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs().cast_signed())
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn bar(time: i64, open: f64, high: f64, low: f64, close: f64, volume: f64) -> Bar {
        Bar {
            time,
            open,
            high,
            low,
            close,
            volume,
        }
    }
    const fn trade(price: f64, qty: f64, time_ms: i64) -> Trade {
        Trade {
            price,
            qty,
            time_ms,
        }
    }

    #[test]
    fn trades_open_and_advance_bars() {
        let mut s = Seconds::default();
        s.apply(1, &trade(100.0, 1.0, 1_000_500));
        s.apply(1, &trade(101.0, 0.5, 1_000_800));
        assert_eq!(s.open[&1], bar(1000, 100.0, 101.0, 100.0, 101.0, 1.5));
        assert_eq!(s.closed, vec![]);

        s.apply(1, &trade(99.0, 2.0, 1_001_100));
        assert_eq!(
            s.closed,
            vec![(1, bar(1000, 100.0, 101.0, 100.0, 101.0, 1.5))]
        );
        assert_eq!(s.open[&1], bar(1001, 99.0, 99.0, 99.0, 99.0, 2.0));
    }

    #[test]
    fn a_trade_after_the_wall_clock_close_extends_the_closed_bar() {
        let mut s = Seconds::default();
        s.apply(1, &trade(100.0, 1.0, 1_000_500));
        s.expire(1001);
        s.dirty.clear(); // already written
        s.apply(1, &trade(98.0, 1.0, 1_000_950));
        // The whole second is rewritten, not replaced by a bar of the late trade alone.
        let merged = bar(1000, 100.0, 100.0, 98.0, 98.0, 2.0);
        assert_eq!(s.dirty[&(1, 1000)], merged);
        assert_eq!(s.closed.last(), Some(&(1, merged)));
        assert!(s.open.is_empty());
        // Older than the last closed second: ignored.
        s.apply(1, &trade(1.0, 1.0, 999_000));
        assert!(s.open.is_empty() && !s.dirty.contains_key(&(1, 999)));
    }

    #[test]
    fn a_late_trade_behind_a_running_second_fixes_history_only() {
        let mut s = Seconds::default();
        s.apply(1, &trade(100.0, 1.0, 1_000_500));
        s.apply(1, &trade(101.0, 1.0, 1_001_000));
        s.closed.clear();
        s.apply(1, &trade(105.0, 1.0, 1_000_900));
        assert_eq!(
            s.dirty[&(1, 1000)],
            bar(1000, 100.0, 105.0, 100.0, 100.0, 2.0)
        );
        assert_eq!(s.closed, vec![]);
        assert_eq!(s.open[&1].time, 1001);
    }
}
