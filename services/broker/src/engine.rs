//! Order triggering (pure). Each 1m update tells us the price range swept since the
//! previous update of that symbol; resting orders fill when the range reaches them.
//!
//! - A new or reloaded order is first checked against the *last* price only (it is
//!   marketable or not right now), never against moves from before it existed.
//! - Limit orders fill at their price, or better when the bar opened through it (gap).
//! - Stop orders trigger at their price, or worse when the bar opened through it.
//! - Market orders fill at the last price, or the next tick's close when there is none.

use std::collections::{HashMap, HashSet};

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
    last: HashMap<String, Tick>,
}

impl Book {
    pub fn seed(&mut self, ticker: &str, close: f64) {
        self.last.entry(ticker.to_owned()).or_insert(Tick {
            time: 0,
            open: close,
            high: close,
            low: close,
            close,
        });
    }

    pub fn has_price(&self, ticker: &str) -> bool {
        self.last.contains_key(ticker)
    }

    pub fn len(&self) -> usize {
        self.by_ticker.values().map(Vec::len).sum()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Replaces one account's open orders; returns those that fill right away.
    pub fn replace_account(&mut self, account_id: &str, orders: Vec<Order>) -> Vec<Trigger> {
        let keep: HashSet<&str> = orders.iter().map(|o| o.id.as_str()).collect();
        for list in self.by_ticker.values_mut() {
            list.retain(|o| o.account_id != account_id);
        }
        self.armed.retain(|id| keep.contains(id.as_str()));
        self.by_ticker.retain(|_, l| !l.is_empty());
        let mut out = Vec::new();
        for o in orders {
            if !self.armed.contains(&o.id) {
                if let Some(price) = self.last.get(&o.ticker).and_then(|t| at_last(&o, t.close)) {
                    out.push(Trigger { order: o, price });
                    continue;
                }
                // Market orders without a price wait for the next tick, unarmed.
                if o.kind != Kind::Market && self.last.contains_key(&o.ticker) {
                    self.armed.insert(o.id.clone());
                }
            }
            self.by_ticker.entry(o.ticker.clone()).or_default().push(o);
        }
        out
    }

    /// Drops every order (before a full reload).
    pub fn clear(&mut self) {
        self.by_ticker.clear();
        self.armed.clear();
    }

    pub fn on_tick(&mut self, ticker: &str, t: Tick) -> Vec<Trigger> {
        let sweep = match self.last.get(ticker) {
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
        self.last.insert(ticker.to_owned(), t);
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

    fn prices(t: &[Trigger]) -> Vec<(&str, f64)> {
        t.iter().map(|t| (t.order.id.as_str(), t.price)).collect()
    }

    #[test]
    fn market_orders_fill_at_the_last_price_or_wait_for_one() {
        let mut b = Book::default();
        let m = order("m", Side::Buy, Kind::Market, 0.0);
        assert_eq!(b.replace_account("a", vec![m.clone()]).len(), 0);
        assert_eq!(
            prices(&b.on_tick("X", tick(60, 10.0, 11.0, 9.0, 10.5))),
            vec![("m", 10.5)]
        );
        let mut b = Book::default();
        b.seed("X", 20.0);
        assert_eq!(prices(&b.replace_account("a", vec![m])), vec![("m", 20.0)]);
    }

    #[test]
    fn new_orders_ignore_moves_from_before_they_existed() {
        let mut b = Book::default();
        b.on_tick("X", tick(60, 100.0, 100.0, 90.0, 100.0)); // the minute already dipped to 90
        assert_eq!(
            b.replace_account("a", vec![order("l", Side::Buy, Kind::Limit, 95.0)])
                .len(),
            0
        );
        // Same minute, nothing new below 90: the old wick must not fill it.
        assert_eq!(b.on_tick("X", tick(60, 100.0, 100.0, 90.0, 99.0)).len(), 0);
        // A new low after the order existed does.
        assert_eq!(
            prices(&b.on_tick("X", tick(60, 100.0, 100.0, 89.0, 98.0))),
            vec![("l", 95.0)]
        );
    }

    #[test]
    fn marketable_limits_fill_at_the_better_last_price() {
        let mut b = Book::default();
        b.seed("X", 100.0);
        let t = b.replace_account("a", vec![order("l", Side::Buy, Kind::Limit, 105.0)]);
        assert_eq!(prices(&t), vec![("l", 100.0)]);
    }

    #[test]
    fn gaps_fill_limits_better_and_stops_worse_at_the_open() {
        let mut b = Book::default();
        b.seed("X", 100.0);
        b.replace_account(
            "a",
            vec![
                order("lim", Side::Buy, Kind::Limit, 95.0),
                order("stop", Side::Sell, Kind::Stop, 96.0),
                order("far", Side::Sell, Kind::Limit, 200.0),
            ],
        );
        let t = b.on_tick("X", tick(60, 92.0, 93.0, 91.0, 92.5));
        assert_eq!(prices(&t), vec![("lim", 92.0), ("stop", 92.0)]);
        assert_eq!(b.len(), 1);
    }

    #[test]
    fn stops_and_limits_on_both_sides_within_a_bar() {
        let mut b = Book::default();
        b.seed("X", 100.0);
        b.replace_account(
            "a",
            vec![
                order("sl", Side::Sell, Kind::Limit, 103.0),
                order("bs", Side::Buy, Kind::Stop, 104.0),
                order("ss", Side::Sell, Kind::Stop, 97.0),
            ],
        );
        let t = b.on_tick("X", tick(60, 100.0, 104.5, 99.0, 101.0));
        assert_eq!(prices(&t), vec![("sl", 103.0), ("bs", 104.0)]);
        assert_eq!(b.on_tick("X", tick(60, 100.0, 104.5, 99.0, 98.0)).len(), 0);
        assert_eq!(
            prices(&b.on_tick("X", tick(120, 98.0, 98.0, 96.0, 96.5))),
            vec![("ss", 97.0)]
        );
    }

    #[test]
    fn reloading_keeps_armed_orders_armed_and_drops_removed_ones() {
        let mut b = Book::default();
        b.seed("X", 100.0);
        let keep = order("k", Side::Buy, Kind::Limit, 90.0);
        b.replace_account(
            "a",
            vec![keep.clone(), order("gone", Side::Buy, Kind::Limit, 80.0)],
        );
        b.on_tick("X", tick(60, 100.0, 100.0, 99.0, 99.5));
        b.replace_account("a", vec![keep]);
        assert_eq!(b.len(), 1);
        assert_eq!(
            prices(&b.on_tick("X", tick(120, 95.0, 95.0, 85.0, 86.0))),
            vec![("k", 90.0)]
        );
    }
}
