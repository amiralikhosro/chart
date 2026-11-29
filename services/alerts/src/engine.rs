//! Pure alert evaluation: no IO, fully unit-tested.

use std::collections::HashMap;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Condition {
    Crossing,
    CrossingUp,
    CrossingDown,
    GreaterThan,
    LessThan,
}

impl Condition {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "crossing" => Self::Crossing,
            "crossing_up" => Self::CrossingUp,
            "crossing_down" => Self::CrossingDown,
            "greater_than" => Self::GreaterThan,
            "less_than" => Self::LessThan,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Crossing => "crossing",
            Self::CrossingUp => "crossing_up",
            Self::CrossingDown => "crossing_down",
            Self::GreaterThan => "greater_than",
            Self::LessThan => "less_than",
        }
    }

    /// Convenience for a single price move (no wick information).
    pub fn met(self, prev: Option<f64>, cur: f64, level: f64) -> bool {
        let (lo, hi) = prev.map_or((cur, cur), |p| (p.min(cur), p.max(cur)));
        self.met_range(prev, Move { lo, hi, close: cur }, level)
    }

    /// `prev`: last observed price (None right after start: crossings need two).
    /// `m`: the range traded since then, so a wick through the level between two updates
    /// still counts as a cross.
    pub fn met_range(self, prev: Option<f64>, m: Move, level: f64) -> bool {
        let up = prev.is_some_and(|p| p < level && m.hi >= level);
        let down = prev.is_some_and(|p| p > level && m.lo <= level);
        let cur = m.close;
        match self {
            Self::Crossing => up || down,
            Self::CrossingUp => up,
            Self::CrossingDown => down,
            Self::GreaterThan => cur > level,
            Self::LessThan => cur < level,
        }
    }
}

/// Price movement since the previous update of a ticker.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Move {
    pub lo: f64,
    pub hi: f64,
    pub close: f64,
}

/// One live bar update (cumulative OHLC of the forming bar).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BarTick {
    pub time: i64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AlertDef {
    pub id: String,
    pub user_id: String,
    pub ticker: String,
    pub condition: Condition,
    pub level: f64,
    /// `once` alerts leave the engine when they fire; others re-fire after the cooldown.
    pub once: bool,
    pub message: String,
    pub webhook_url: Option<String>,
    pub webhook_secret: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fire {
    pub alert: AlertDef,
    pub price: f64,
}

/// Every-time alerts fire at most once per this window.
pub const COOLDOWN: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct Engine {
    by_ticker: HashMap<String, Vec<AlertDef>>,
    last_price: HashMap<String, f64>,
    last_bar: HashMap<String, BarTick>,
    last_fired: HashMap<String, Instant>,
}

impl Engine {
    /// Replaces the active alerts of one user (after a change notification).
    pub fn replace_user(&mut self, user_id: &str, alerts: Vec<AlertDef>) {
        for list in self.by_ticker.values_mut() {
            list.retain(|a| a.user_id != user_id);
        }
        for a in alerts {
            self.by_ticker.entry(a.ticker.clone()).or_default().push(a);
        }
        self.by_ticker.retain(|_, v| !v.is_empty());
    }

    /// Replaces everything (startup, or after a missed notification).
    pub fn replace_all(&mut self, alerts: Vec<AlertDef>) {
        self.by_ticker.clear();
        for a in alerts {
            self.by_ticker.entry(a.ticker.clone()).or_default().push(a);
        }
    }

    pub fn len(&self) -> usize {
        self.by_ticker.values().map(Vec::len).sum()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Seed the last known price (e.g. the latest stored close at startup), so the first
    /// live update after a restart can already complete a crossing.
    pub fn seed(&mut self, ticker: &str, price: f64) {
        self.last_price.insert(ticker.to_owned(), price);
    }

    /// Feed a live bar update. Only the part of the bar's range that is new since the
    /// previous update counts: a wick made before this service saw the bar does not.
    pub fn on_bar(&mut self, ticker: &str, bar: BarTick, now: Instant) -> Vec<Fire> {
        let prev = self.last_price.get(ticker).copied();
        let last = self.last_bar.insert(ticker.to_owned(), bar);
        let anchor = prev.unwrap_or(bar.close);
        let (lo, hi) = match last {
            // Same bar: a new extreme means price went there since the last update.
            Some(l) if l.time == bar.time => (
                if bar.low < l.low {
                    bar.low
                } else {
                    anchor.min(bar.close)
                },
                if bar.high > l.high {
                    bar.high
                } else {
                    anchor.max(bar.close)
                },
            ),
            // A new bar we saw from its start: its whole range is new.
            Some(_) => (bar.low.min(anchor), bar.high.max(anchor)),
            // First update after start: only the move from the seeded price is known.
            None => (anchor.min(bar.close), anchor.max(bar.close)),
        };
        self.evaluate(
            ticker,
            prev,
            Move {
                lo,
                hi,
                close: bar.close,
            },
            now,
        )
    }

    /// Feed a plain price (no wick information); returns the alerts that fire now.
    pub fn on_price(&mut self, ticker: &str, price: f64, now: Instant) -> Vec<Fire> {
        let prev = self.last_price.get(ticker).copied();
        let (lo, hi) = prev.map_or((price, price), |p| (p.min(price), p.max(price)));
        self.evaluate(
            ticker,
            prev,
            Move {
                lo,
                hi,
                close: price,
            },
            now,
        )
    }

    fn evaluate(&mut self, ticker: &str, prev: Option<f64>, m: Move, now: Instant) -> Vec<Fire> {
        self.last_price.insert(ticker.to_owned(), m.close);
        let price = m.close;
        let Some(list) = self.by_ticker.get_mut(ticker) else {
            return Vec::new();
        };
        let mut fired = Vec::new();
        let last_fired = &mut self.last_fired;
        list.retain(|a| {
            if !a.condition.met_range(prev, m, a.level) {
                return true;
            }
            if !a.once
                && last_fired
                    .get(&a.id)
                    .is_some_and(|t| now.duration_since(*t) < COOLDOWN)
            {
                return true;
            }
            last_fired.insert(a.id.clone(), now);
            fired.push(Fire {
                alert: a.clone(),
                price,
            });
            !a.once
        });
        fired
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn alert(id: &str, condition: Condition, level: f64, once: bool) -> AlertDef {
        AlertDef {
            id: id.into(),
            user_id: "u".into(),
            ticker: "X:Y".into(),
            condition,
            level,
            once,
            message: String::new(),
            webhook_url: None,
            webhook_secret: "s".into(),
        }
    }

    #[test]
    fn crossings_need_a_previous_price() {
        assert!(!Condition::Crossing.met(None, 101.0, 100.0));
        assert!(Condition::Crossing.met(Some(99.0), 100.0, 100.0));
        assert!(Condition::Crossing.met(Some(101.0), 100.0, 100.0));
        assert!(Condition::CrossingUp.met(Some(99.0), 101.0, 100.0));
        assert!(!Condition::CrossingUp.met(Some(101.0), 99.0, 100.0));
        assert!(Condition::CrossingDown.met(Some(101.0), 99.0, 100.0));
        // Touching without crossing from the other side does not count twice.
        assert!(!Condition::Crossing.met(Some(100.0), 100.5, 100.0));
    }

    #[test]
    fn state_conditions_fire_immediately() {
        assert!(Condition::GreaterThan.met(None, 101.0, 100.0));
        assert!(!Condition::GreaterThan.met(None, 100.0, 100.0));
        assert!(Condition::LessThan.met(Some(1.0), 99.0, 100.0));
    }

    #[test]
    fn once_alerts_fire_once_and_leave() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::CrossingUp, 100.0, true)]);
        let t = Instant::now();
        assert_eq!(e.on_price("X:Y", 99.0, t).len(), 0); // seeds prev
        let fired = e.on_price("X:Y", 100.5, t);
        assert_eq!(fired.len(), 1);
        assert!((fired[0].price - 100.5).abs() < f64::EPSILON);
        assert_eq!(e.len(), 0);
        assert_eq!(e.on_price("X:Y", 99.0, t).len(), 0);
        assert_eq!(e.on_price("X:Y", 101.0, t).len(), 0);
    }

    #[test]
    fn every_time_alerts_respect_the_cooldown() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::GreaterThan, 100.0, false)]);
        let t0 = Instant::now();
        assert_eq!(e.on_price("X:Y", 101.0, t0).len(), 1);
        assert_eq!(
            e.on_price("X:Y", 102.0, t0 + Duration::from_secs(30)).len(),
            0
        );
        assert_eq!(e.on_price("X:Y", 102.0, t0 + COOLDOWN).len(), 1);
        assert_eq!(e.len(), 1);
    }

    #[test]
    fn replace_user_only_touches_that_user() {
        let mut e = Engine::default();
        let mut other = alert("b", Condition::LessThan, 1.0, true);
        other.user_id = "v".into();
        e.replace_all(vec![alert("a", Condition::LessThan, 1.0, true), other]);
        e.replace_user("u", vec![]);
        assert_eq!(e.len(), 1);
        e.replace_user("u", vec![alert("c", Condition::LessThan, 1.0, true)]);
        assert_eq!(e.len(), 2);
    }

    fn tick(time: i64, high: f64, low: f64, close: f64) -> BarTick {
        BarTick {
            time,
            high,
            low,
            close,
        }
    }

    #[test]
    fn a_wick_through_the_level_between_updates_is_a_cross() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::CrossingUp, 100.0, true)]);
        let t = Instant::now();
        assert_eq!(e.on_bar("X:Y", tick(60, 99.0, 98.0, 99.0), t).len(), 0);
        // Spiked to 100.5 and came back to 99.2 before the next update arrived.
        assert_eq!(e.on_bar("X:Y", tick(60, 100.5, 98.0, 99.2), t).len(), 1);
    }

    #[test]
    fn a_wick_made_before_we_saw_the_bar_does_not_count() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::CrossingUp, 100.0, true)]);
        e.seed("X:Y", 99.0);
        // First update after start: the bar's earlier high is history, not a new cross.
        assert_eq!(
            e.on_bar("X:Y", tick(60, 101.0, 98.0, 99.5), Instant::now())
                .len(),
            0
        );
    }

    #[test]
    fn seeding_lets_the_first_update_complete_a_cross() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::CrossingUp, 100.0, true)]);
        e.seed("X:Y", 99.0);
        assert_eq!(
            e.on_bar("X:Y", tick(60, 100.2, 99.0, 100.2), Instant::now())
                .len(),
            1
        );
    }

    #[test]
    fn other_tickers_do_not_fire() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::GreaterThan, 1.0, true)]);
        assert_eq!(e.on_price("OTHER:Z", 5.0, Instant::now()).len(), 0);
    }
}
