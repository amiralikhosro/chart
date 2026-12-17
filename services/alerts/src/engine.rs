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

/// A drawn line: two (time, price) points, t1 < t2, and where it continues past them.
#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize)]
pub struct Line {
    pub t1: f64,
    pub p1: f64,
    pub t2: f64,
    pub p2: f64,
    pub extend: Extend,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Extend {
    None,
    Left,
    Right,
    Both,
}

impl Line {
    /// The line's price at UNIX time `t`, or None where it doesn't reach (a segment's
    /// ends, a ray's start).
    pub fn level_at(&self, t: f64) -> Option<f64> {
        if self.t2 <= self.t1 {
            return None;
        }
        let left = matches!(self.extend, Extend::Left | Extend::Both);
        let right = matches!(self.extend, Extend::Right | Extend::Both);
        if (t < self.t1 && !left) || (t > self.t2 && !right) {
            return None;
        }
        Some(self.p1 + (self.p2 - self.p1) * (t - self.t1) / (self.t2 - self.t1))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct AlertDef {
    pub id: String,
    pub user_id: String,
    pub ticker: String,
    pub condition: Condition,
    /// Fixed price level (price alerts).
    pub level: f64,
    /// Drawing alerts: the level moves along this line.
    pub line: Option<Line>,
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
    /// The level crossed (a drawing alert's line price at that moment).
    pub level: f64,
}

impl AlertDef {
    /// Level to test at UNIX time `t` (None: a drawing alert whose line isn't live then).
    pub fn level_at(&self, t: f64) -> Option<f64> {
        match self.line {
            Some(l) => l.level_at(t),
            None => Some(self.level),
        }
    }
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
        self.prune_cooldowns();
    }

    /// Cooldowns of alerts that no longer exist (deleted, fired once) are dropped, so the
    /// map doesn't grow with every alert ever fired.
    fn prune_cooldowns(&mut self) {
        let live: std::collections::HashSet<&str> = self
            .by_ticker
            .values()
            .flatten()
            .map(|a| a.id.as_str())
            .collect();
        self.last_fired.retain(|id, _| live.contains(id.as_str()));
    }

    /// Puts back a `once` alert whose fire couldn't be recorded (DB error): it left the
    /// engine when it fired, and must keep being watched until a fire is stored.
    pub fn restore(&mut self, alert: AlertDef) {
        let list = self.by_ticker.entry(alert.ticker.clone()).or_default();
        if !list.iter().any(|a| a.id == alert.id) {
            list.push(alert);
        }
    }

    /// Replaces everything (startup, or after a missed notification).
    pub fn replace_all(&mut self, alerts: Vec<AlertDef>) {
        self.by_ticker.clear();
        for a in alerts {
            self.by_ticker.entry(a.ticker.clone()).or_default().push(a);
        }
        self.prune_cooldowns();
    }

    pub fn len(&self) -> usize {
        self.by_ticker.values().map(Vec::len).sum()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Seed the last known price (e.g. the latest stored close at startup), so the first
    /// live update after a restart can already complete a crossing. A price already seen
    /// live is newer than the database and stays.
    pub fn seed(&mut self, ticker: &str, price: f64) {
        self.last_price.entry(ticker.to_owned()).or_insert(price);
    }

    /// Feed a live bar update. Only the part of the bar's range that is new since the
    /// previous update counts: a wick made before this service saw the bar does not.
    pub fn on_bar(&mut self, ticker: &str, bar: BarTick, now: Instant, unix: f64) -> Vec<Fire> {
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
            unix,
        )
    }

    /// Alerts whose level was crossed while this service wasn't watching: `prev` is the last
    /// close before the gap, `m` the range traded in it. Fixed levels only (a drawing's
    /// level moved meanwhile). `known`: alerts that already existed when the gap began.
    pub fn missed(
        &mut self,
        ticker: &str,
        prev: f64,
        m: Move,
        now: Instant,
        known: &std::collections::HashSet<String>,
    ) -> Vec<Fire> {
        let Some(alerts) = self.by_ticker.get_mut(ticker) else {
            return Vec::new();
        };
        let mut fires = Vec::new();
        alerts.retain(|a| {
            if a.line.is_some()
                || !known.contains(&a.id)
                || !a.condition.met_range(Some(prev), m, a.level)
            {
                return true;
            }
            self.last_fired.insert(a.id.clone(), now);
            fires.push(Fire {
                alert: a.clone(),
                price: m.close,
                level: a.level,
            });
            !a.once
        });
        fires
    }

    /// Feed a plain price (no wick information); returns the alerts that fire now.
    pub fn on_price(&mut self, ticker: &str, price: f64, now: Instant, unix: f64) -> Vec<Fire> {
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
            unix,
        )
    }

    fn evaluate(
        &mut self,
        ticker: &str,
        prev: Option<f64>,
        m: Move,
        now: Instant,
        unix: f64,
    ) -> Vec<Fire> {
        self.last_price.insert(ticker.to_owned(), m.close);
        let price = m.close;
        let Some(list) = self.by_ticker.get_mut(ticker) else {
            return Vec::new();
        };
        let mut fired = Vec::new();
        let last_fired = &mut self.last_fired;
        list.retain(|a| {
            // A drawn line is tested at its price now: over one update it barely moves.
            let Some(level) = a.level_at(unix) else {
                return true;
            };
            if !a.condition.met_range(prev, m, level) {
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
                level,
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
            line: None,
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
    fn crossings_during_an_outage_fire_once_afterwards() {
        let mut e = Engine::default();
        e.replace_all(vec![
            alert("crossed", Condition::CrossingUp, 100.0, true),
            alert("new", Condition::CrossingUp, 100.0, true),
            alert("far", Condition::CrossingUp, 200.0, true),
        ]);
        let known = ["crossed".to_owned(), "far".to_owned()].into();
        // Went to 105 and came back: only the bars of the gap show it.
        let m = Move {
            lo: 95.0,
            hi: 105.0,
            close: 98.0,
        };
        let fires = e.missed("X:Y", 97.0, m, Instant::now(), &known);
        assert_eq!(fires.len(), 1);
        assert_eq!(fires[0].alert.id, "crossed");
        assert_eq!(e.missed("X:Y", 97.0, m, Instant::now(), &known).len(), 0);
        assert_eq!(e.len(), 2);
    }

    #[test]
    fn once_alerts_fire_once_and_leave() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::CrossingUp, 100.0, true)]);
        let t = Instant::now();
        assert_eq!(e.on_price("X:Y", 99.0, t, 0.0).len(), 0); // seeds prev
        let fired = e.on_price("X:Y", 100.5, t, 0.0);
        assert_eq!(fired.len(), 1);
        assert!((fired[0].price - 100.5).abs() < f64::EPSILON);
        assert_eq!(e.len(), 0);
        assert_eq!(e.on_price("X:Y", 99.0, t, 0.0).len(), 0);
        assert_eq!(e.on_price("X:Y", 101.0, t, 0.0).len(), 0);
    }

    #[test]
    fn every_time_alerts_respect_the_cooldown() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::GreaterThan, 100.0, false)]);
        let t0 = Instant::now();
        assert_eq!(e.on_price("X:Y", 101.0, t0, 0.0).len(), 1);
        assert_eq!(
            e.on_price("X:Y", 102.0, t0 + Duration::from_secs(30), 0.0)
                .len(),
            0
        );
        assert_eq!(e.on_price("X:Y", 102.0, t0 + COOLDOWN, 0.0).len(), 1);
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
        assert_eq!(e.on_bar("X:Y", tick(60, 99.0, 98.0, 99.0), t, 0.0).len(), 0);
        // Spiked to 100.5 and came back to 99.2 before the next update arrived.
        assert_eq!(
            e.on_bar("X:Y", tick(60, 100.5, 98.0, 99.2), t, 0.0).len(),
            1
        );
    }

    #[test]
    fn a_wick_made_before_we_saw_the_bar_does_not_count() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::CrossingUp, 100.0, true)]);
        e.seed("X:Y", 99.0);
        // First update after start: the bar's earlier high is history, not a new cross.
        assert_eq!(
            e.on_bar("X:Y", tick(60, 101.0, 98.0, 99.5), Instant::now(), 0.0)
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
            e.on_bar("X:Y", tick(60, 100.2, 99.0, 100.2), Instant::now(), 0.0)
                .len(),
            1
        );
    }

    #[test]
    fn lines_have_a_level_only_where_they_reach() {
        let seg = Line {
            t1: 100.0,
            p1: 10.0,
            t2: 200.0,
            p2: 20.0,
            extend: Extend::None,
        };
        assert_eq!(seg.level_at(150.0), Some(15.0));
        assert_eq!(seg.level_at(250.0), None);
        assert_eq!(seg.level_at(50.0), None);
        let ray = Line {
            extend: Extend::Right,
            ..seg
        };
        assert_eq!(ray.level_at(300.0), Some(30.0));
        assert_eq!(ray.level_at(50.0), None);
        let both = Line {
            extend: Extend::Both,
            ..seg
        };
        assert_eq!(both.level_at(0.0), Some(0.0));
    }

    #[test]
    fn a_rising_trend_line_is_crossed_where_it_is_now() {
        let mut e = Engine::default();
        let mut a = alert("t", Condition::CrossingDown, 0.0, true);
        // Support from 100 at t=0 rising to 110 at t=1000, extended right.
        a.line = Some(Line {
            t1: 0.0,
            p1: 100.0,
            t2: 1000.0,
            p2: 110.0,
            extend: Extend::Right,
        });
        e.replace_all(vec![a]);
        let t = Instant::now();
        e.seed("X:Y", 125.0);
        // At t=2000 the line is at 120: 121 is still above it…
        assert_eq!(e.on_price("X:Y", 121.0, t, 2000.0).len(), 0);
        // …and 119 crosses down through it; the fire reports the line's level then.
        let fired = e.on_price("X:Y", 119.0, t, 2000.0);
        assert_eq!(fired.len(), 1);
        assert!((fired[0].level - 120.0).abs() < 1e-9);
    }

    #[test]
    fn a_segment_does_not_fire_past_its_end() {
        let mut e = Engine::default();
        let mut a = alert("s", Condition::Crossing, 0.0, true);
        a.line = Some(Line {
            t1: 0.0,
            p1: 100.0,
            t2: 1000.0,
            p2: 100.0,
            extend: Extend::None,
        });
        e.replace_all(vec![a]);
        e.seed("X:Y", 99.0);
        assert_eq!(e.on_price("X:Y", 101.0, Instant::now(), 5000.0).len(), 0);
        assert_eq!(e.len(), 1, "still waiting (the line may be edited)");
    }

    #[test]
    fn other_tickers_do_not_fire() {
        let mut e = Engine::default();
        e.replace_all(vec![alert("a", Condition::GreaterThan, 1.0, true)]);
        assert_eq!(e.on_price("OTHER:Z", 5.0, Instant::now(), 0.0).len(), 0);
    }
}
