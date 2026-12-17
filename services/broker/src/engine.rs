//! Order triggering (pure). Each 1m update tells us the price range swept since the
//! previous update of that symbol; resting orders fill when the range reaches them.
//!
//! - A new, repriced or reloaded order is first checked against the *last* price only (it
//!   is marketable or not right now), never against moves from before it existed.
//! - Only a recently received price counts as the last one: after a restart, or while a
//!   market is closed, orders wait for the next update instead of filling at an old price.
//! - Limit orders fill at their price, or better when the bar opened through it (gap).
//! - Stop orders trigger at their price, or worse when the bar opened through it.
//! - Market orders fill at the last price, or the next update's close when there is none.

use std::collections::{HashMap, HashSet};

/// Age (seconds) up to which a received price still counts as the current one.
const FRESH_SECS: i64 = 60;
/// Bars that opened longer ago than this carry no current price (sources repeat the last
/// bar of a closed session). Leaves room for the 15-minute delay of some exchanges.
const STALE_BAR_SECS: i64 = 20 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Market,
    Limit,
    Stop,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Order {
    pub id: String,
    pub account_id: String,
    pub ticker: String,
    pub side: Side,
    pub kind: Kind,
    /// Limit or stop price (unused for market orders).
    pub price: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Tick {
    pub time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Trigger {
    pub order: Order,
    pub price: f64,
}

/// Price movement since the previous update: `[lo, hi]`, and the open when a new bar
/// started (gaps fill at the open).
#[derive(Debug, Clone, Copy)]
struct Sweep {
    lo: f64,
    hi: f64,
    gap_open: Option<f64>,
}

/// Fill price of `o` if the sweep reached it.
fn hit(o: &Order, s: Sweep) -> Option<f64> {
    let open = s.gap_open;
    match (o.kind, o.side) {
        (Kind::Market, _) => None,
        (Kind::Limit, Side::Buy) => {
            (s.lo <= o.price).then(|| open.filter(|&p| p < o.price).unwrap_or(o.price))
        }
        (Kind::Limit, Side::Sell) => {
            (s.hi >= o.price).then(|| open.filter(|&p| p > o.price).unwrap_or(o.price))
        }
        (Kind::Stop, Side::Buy) => {
            (s.hi >= o.price).then(|| open.filter(|&p| p > o.price).unwrap_or(o.price))
        }
        (Kind::Stop, Side::Sell) => {
            (s.lo <= o.price).then(|| open.filter(|&p| p < o.price).unwrap_or(o.price))
        }
    }
}

/// Fill price of `o` at the current price `last` (marketable right now?).
fn at_last(o: &Order, last: f64) -> Option<f64> {
    let fills = match (o.kind, o.side) {
        (Kind::Market, _) => true,
        (Kind::Limit, Side::Buy) | (Kind::Stop, Side::Sell) => last <= o.price,
        (Kind::Limit, Side::Sell) | (Kind::Stop, Side::Buy) => last >= o.price,
    };
    fills.then_some(last)
}

#[derive(Default)]
pub struct Book {
    by_ticker: HashMap<String, Vec<Order>>,
    /// Orders that have seen at least one price since they were loaded.
    armed: HashSet<String>,
    /// Latest update of each symbol and when it was received (unix seconds).
    last: HashMap<String, (Tick, i64)>,
}

impl Book {
    pub fn len(&self) -> usize {
        self.by_ticker.values().map(Vec::len).sum()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Replaces one account's open orders; returns those that fill right away.
    pub fn replace_account(
        &mut self,
        account_id: &str,
        orders: Vec<Order>,
        now: i64,
    ) -> Vec<Trigger> {
        // An order keeps watching the sweep only while its price is unchanged.
        let mut still_armed = HashSet::new();
        for list in self.by_ticker.values_mut() {
            list.retain(|old| {
                if old.account_id != account_id {
                    return true;
                }
                if self.armed.remove(&old.id) && orders.contains(old) {
                    still_armed.insert(old.id.clone());
                }
                false
            });
        }
        self.armed.extend(still_armed);
        self.by_ticker.retain(|_, l| !l.is_empty());
        let mut out = Vec::new();
        for o in orders {
            if !self.armed.contains(&o.id)
                && let Some((t, seen)) = self.last.get(&o.ticker)
                && now - seen <= FRESH_SECS
            {
                if let Some(price) = at_last(&o, t.close) {
                    out.push(Trigger { order: o, price });
                    continue;
                }
                self.armed.insert(o.id.clone());
            }
            self.by_ticker.entry(o.ticker.clone()).or_default().push(o);
        }
        out
    }

    /// Replaces the orders of every account (accounts missing from `all` have none left).
    pub fn replace_all(&mut self, all: Vec<(String, Vec<Order>)>, now: i64) -> Vec<Trigger> {
        let listed: HashSet<&str> = all.iter().map(|(a, _)| a.as_str()).collect();
        let gone: HashSet<String> = self
            .by_ticker
            .values()
            .flatten()
            .filter(|o| !listed.contains(o.account_id.as_str()))
            .map(|o| o.account_id.clone())
            .collect();
        for account in gone {
            self.replace_account(&account, Vec::new(), now);
        }
        all.into_iter()
            .flat_map(|(account, orders)| self.replace_account(&account, orders, now))
            .collect()
    }

    /// A live 1m update received at `now`.
    pub fn on_tick(&mut self, ticker: &str, t: Tick, now: i64) -> Vec<Trigger> {
        if now - t.time > STALE_BAR_SECS {
            return Vec::new();
        }
        let sweep = match self.last.get(ticker).map(|(p, _)| p) {
            Some(p) if t.time < p.time => return Vec::new(), // stale
            Some(p) if t.time == p.time => Sweep {
                lo: p
                    .close
                    .min(t.close)
                    .min(if t.low < p.low { t.low } else { f64::INFINITY }),
                hi: p.close.max(t.close).max(if t.high > p.high {
                    t.high
                } else {
                    f64::NEG_INFINITY
                }),
                gap_open: None,
            },
            Some(p) => Sweep {
                lo: p.close.min(t.low),
                hi: p.close.max(t.high),
                gap_open: Some(t.open),
            },
            None => Sweep {
                lo: t.close,
                hi: t.close,
                gap_open: None,
            },
        };
        self.last.insert(ticker.to_owned(), (t, now));
        let Some(list) = self.by_ticker.get_mut(ticker) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        list.retain(|o| {
            let price = if self.armed.contains(&o.id) {
                hit(o, sweep)
            } else {
                at_last(o, t.close)
            };
            if let Some(price) = price {
                out.push(Trigger {
                    order: o.clone(),
                    price,
                });
                false
            } else {
                self.armed.insert(o.id.clone());
                true
            }
        });
        for t in &out {
            self.armed.remove(&t.order.id);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn order(id: &str, side: Side, kind: Kind, price: f64) -> Order {
        Order {
            id: id.into(),
            account_id: "a".into(),
            ticker: "X".into(),
            side,
            kind,
            price,
        }
    }

    fn tick(time: i64, o: f64, h: f64, l: f64, c: f64) -> Tick {
        Tick {
            time,
            open: o,
            high: h,
            low: l,
            close: c,
        }
    }

    /// A live price just before the minute the tests trade in.
    fn live(b: &mut Book, price: f64) {
        b.on_tick("X", tick(0, price, price, price, price), 0);
    }

    fn prices(t: &[Trigger]) -> Vec<(&str, f64)> {
        t.iter().map(|t| (t.order.id.as_str(), t.price)).collect()
    }

    #[test]
    fn market_orders_fill_at_the_last_price_or_wait_for_one() {
        let mut b = Book::default();
        let m = order("m", Side::Buy, Kind::Market, 0.0);
        assert_eq!(b.replace_account("a", vec![m.clone()], 0).len(), 0);
        assert_eq!(
            prices(&b.on_tick("X", tick(60, 10.0, 11.0, 9.0, 10.5), 60)),
            vec![("m", 10.5)]
        );
        let mut b = Book::default();
        live(&mut b, 20.0);
        assert_eq!(
            prices(&b.replace_account("a", vec![m], 0)),
            vec![("m", 20.0)]
        );
    }

    #[test]
    fn new_orders_ignore_moves_from_before_they_existed() {
        let mut b = Book::default();
        b.on_tick("X", tick(60, 100.0, 100.0, 90.0, 100.0), 60); // the minute already dipped to 90
        assert_eq!(
            b.replace_account("a", vec![order("l", Side::Buy, Kind::Limit, 95.0)], 0)
                .len(),
            0
        );
        // Same minute, nothing new below 90: the old wick must not fill it.
        assert_eq!(
            b.on_tick("X", tick(60, 100.0, 100.0, 90.0, 99.0), 60).len(),
            0
        );
        // A new low after the order existed does.
        assert_eq!(
            prices(&b.on_tick("X", tick(60, 100.0, 100.0, 89.0, 98.0), 60)),
            vec![("l", 95.0)]
        );
    }

    #[test]
    fn marketable_limits_fill_at_the_better_last_price() {
        let mut b = Book::default();
        live(&mut b, 100.0);
        let t = b.replace_account("a", vec![order("l", Side::Buy, Kind::Limit, 105.0)], 0);
        assert_eq!(prices(&t), vec![("l", 100.0)]);
    }

    #[test]
    fn gaps_fill_limits_better_and_stops_worse_at_the_open() {
        let mut b = Book::default();
        live(&mut b, 100.0);
        b.replace_account(
            "a",
            vec![
                order("lim", Side::Buy, Kind::Limit, 95.0),
                order("stop", Side::Sell, Kind::Stop, 96.0),
                order("far", Side::Sell, Kind::Limit, 200.0),
            ],
            0,
        );
        let t = b.on_tick("X", tick(60, 92.0, 93.0, 91.0, 92.5), 60);
        assert_eq!(prices(&t), vec![("lim", 92.0), ("stop", 92.0)]);
        assert_eq!(b.len(), 1);
    }

    #[test]
    fn stops_and_limits_on_both_sides_within_a_bar() {
        let mut b = Book::default();
        live(&mut b, 100.0);
        b.replace_account(
            "a",
            vec![
                order("sl", Side::Sell, Kind::Limit, 103.0),
                order("bs", Side::Buy, Kind::Stop, 104.0),
                order("ss", Side::Sell, Kind::Stop, 97.0),
            ],
            0,
        );
        let t = b.on_tick("X", tick(60, 100.0, 104.5, 99.0, 101.0), 60);
        assert_eq!(prices(&t), vec![("sl", 103.0), ("bs", 104.0)]);
        assert_eq!(
            b.on_tick("X", tick(60, 100.0, 104.5, 99.0, 98.0), 60).len(),
            0
        );
        assert_eq!(
            prices(&b.on_tick("X", tick(120, 98.0, 98.0, 96.0, 96.5), 120)),
            vec![("ss", 97.0)]
        );
    }

    #[test]
    fn reloading_keeps_armed_orders_armed_and_drops_removed_ones() {
        let mut b = Book::default();
        live(&mut b, 100.0);
        let keep = order("k", Side::Buy, Kind::Limit, 90.0);
        b.replace_account(
            "a",
            vec![keep.clone(), order("gone", Side::Buy, Kind::Limit, 80.0)],
            0,
        );
        b.on_tick("X", tick(60, 100.0, 100.0, 99.0, 99.5), 60);
        b.replace_account("a", vec![keep], 0);
        assert_eq!(b.len(), 1);
        assert_eq!(
            prices(&b.on_tick("X", tick(120, 95.0, 95.0, 85.0, 86.0), 120)),
            vec![("k", 90.0)]
        );
    }

    #[test]
    fn an_old_price_never_fills_an_order() {
        // Friday's close is all we know: a market order waits for the next live price.
        let mut b = Book::default();
        live(&mut b, 100.0);
        let later = 3 * 86_400;
        let m = order("m", Side::Buy, Kind::Market, 0.0);
        assert_eq!(b.replace_account("a", vec![m], later).len(), 0);
        // The source repeating the closed session's last bar is not a live price.
        assert_eq!(
            b.on_tick("X", tick(60, 100.0, 100.0, 100.0, 100.0), later)
                .len(),
            0
        );
        let open = b.on_tick("X", tick(later, 120.0, 121.0, 119.0, 120.5), later + 5);
        assert_eq!(prices(&open), vec![("m", 120.5)]);
    }

    #[test]
    fn after_a_restart_earlier_wicks_of_the_running_minute_fill_nothing() {
        let mut b = Book::default();
        let l = order("l", Side::Buy, Kind::Limit, 95.0);
        b.replace_account("a", vec![l], 70);
        // The first update seen already carries a dip to 90 from before the order.
        assert_eq!(
            b.on_tick("X", tick(60, 100.0, 100.0, 90.0, 99.0), 71).len(),
            0
        );
        assert_eq!(
            prices(&b.on_tick("X", tick(60, 100.0, 100.0, 89.0, 98.0), 72)),
            vec![("l", 95.0)]
        );
    }

    #[test]
    fn a_repriced_order_is_checked_like_a_new_one() {
        let mut b = Book::default();
        live(&mut b, 95.0);
        b.replace_account("a", vec![order("l", Side::Buy, Kind::Limit, 90.0)], 0);
        // Raised through the market: fills at the market, not at its own worse price.
        let t = b.replace_account("a", vec![order("l", Side::Buy, Kind::Limit, 100.0)], 1);
        assert_eq!(prices(&t), vec![("l", 95.0)]);
    }

    #[test]
    fn a_full_reload_keeps_watching_and_drops_accounts_without_orders() {
        let mut b = Book::default();
        live(&mut b, 100.0);
        let l = order("l", Side::Buy, Kind::Limit, 95.0);
        let mut other = order("o", Side::Buy, Kind::Limit, 95.0);
        other.account_id = "b".into();
        b.replace_account("a", vec![l.clone()], 0);
        b.replace_account("b", vec![other], 0);
        assert_eq!(b.replace_all(vec![("a".into(), vec![l])], 1).len(), 0);
        assert_eq!(b.len(), 1);
        // Still armed: a wick that closes back above the limit fills it.
        assert_eq!(
            prices(&b.on_tick("X", tick(0, 100.0, 100.0, 94.0, 99.0), 2)),
            vec![("l", 95.0)]
        );
    }
}
