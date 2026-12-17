//! Script alerts: one `alert(…)` condition of a `ChartScript`, evaluated when a bar of the
//! alert's interval closes. The script runs over recent history (from the database) plus
//! the just-closed bar, exactly as the chart runs it.

use std::collections::HashMap;

/// Bars every script alert gets (indicator warm-up)…
const MIN_HISTORY: i64 = 500;
/// …and the most any gets: each closed bar reads them from the database again.
const MAX_HISTORY: i64 = 10_000;

/// OHLCV history in the column layout `lang::Bars` borrows.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct History {
    pub time: Vec<f64>,
    pub open: Vec<f64>,
    pub high: Vec<f64>,
    pub low: Vec<f64>,
    pub close: Vec<f64>,
    pub volume: Vec<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bar {
    pub time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

impl History {
    pub fn len(&self) -> usize {
        self.close.len()
    }

    pub fn is_empty(&self) -> bool {
        self.close.is_empty()
    }

    pub fn push(&mut self, b: Bar) {
        #[allow(clippy::cast_precision_loss)]
        self.time.push(b.time as f64);
        self.open.push(b.open);
        self.high.push(b.high);
        self.low.push(b.low);
        self.close.push(b.close);
        self.volume.push(b.volume);
    }

    /// Flat bars in slots without a trade, up to `end` (exclusive), as on the chart. Holes over
    /// a day are missing data, not quiet, and stay (`maxQuietGap` in @repo/types).
    #[must_use]
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
    pub fn fill_quiet(&self, step: i64, end: i64) -> Self {
        let longest = (3 * step).max(86_400);
        let mut out = Self::default();
        for i in 0..self.len() {
            let time = self.time[i] as i64;
            out.push(Bar {
                time,
                open: self.open[i],
                high: self.high[i],
                low: self.low[i],
                close: self.close[i],
                volume: self.volume[i],
            });
            let next = self.time.get(i + 1).map_or(end, |t| *t as i64);
            if next - time - step > longest {
                continue;
            }
            let close = self.close[i];
            for t in (1..).map(|k| time + k * step).take_while(|t| *t < next) {
                out.push(Bar {
                    time: t,
                    open: close,
                    high: close,
                    low: close,
                    close,
                    volume: 0.0,
                });
            }
        }
        out
    }

    /// Puts the just-closed bar in place: it replaces a stored bar with the same time
    /// (stored copies may lag the stream) or extends the history.
    pub fn merge_last(&mut self, b: Bar) {
        #[allow(clippy::cast_precision_loss)]
        let t = b.time as f64;
        match self.time.iter().rposition(|&x| x <= t) {
            #[allow(clippy::float_cmp)] // times are whole seconds
            Some(i) if self.time[i] == t => {
                self.time.truncate(i);
                for col in [
                    &mut self.open,
                    &mut self.high,
                    &mut self.low,
                    &mut self.close,
                    &mut self.volume,
                ] {
                    col.truncate(i);
                }
                self.push(b);
            }
            Some(i) => {
                // Drop anything after the closed bar (it can't exist yet; be safe).
                self.time.truncate(i + 1);
                for col in [
                    &mut self.open,
                    &mut self.high,
                    &mut self.low,
                    &mut self.close,
                    &mut self.volume,
                ] {
                    col.truncate(i + 1);
                }
                self.push(b);
            }
            None => {
                *self = Self::default();
                self.push(b);
            }
        }
    }

    pub fn bars(&self) -> lang::Bars<'_> {
        lang::Bars {
            time: &self.time,
            open: &self.open,
            high: &self.high,
            low: &self.low,
            close: &self.close,
            volume: &self.volume,
        }
    }
}

pub struct ScriptAlert {
    pub id: String,
    pub user_id: String,
    pub ticker: String,
    pub interval: String,
    pub compiled: lang::Compiled,
    pub inputs: Vec<f64>,
    pub alert_index: usize,
    /// The user's message, or the script's own `alert(…)` message.
    pub message: String,
    pub once: bool,
    pub webhook_url: Option<String>,
    pub webhook_secret: String,
}

impl ScriptAlert {
    /// Bars of history to run over, so the result matches the chart's.
    pub fn history_bars(&self) -> i64 {
        let need = lang::warmup_bars(&self.compiled, &self.inputs);
        i64::try_from(need)
            .unwrap_or(MAX_HISTORY)
            .clamp(MIN_HISTORY, MAX_HISTORY)
    }

    /// Whether the condition holds on the last (just-closed) bar.
    pub fn fires_on_last(&self, h: &History) -> bool {
        if h.is_empty() {
            return false;
        }
        let out = lang::run(&self.compiled, &self.inputs, h.bars());
        out.alerts
            .get(self.alert_index)
            .and_then(|bars| bars.last())
            .is_some_and(|&i| i + 1 == h.len())
    }
}

/// Active script alerts by (ticker, interval).
#[derive(Default)]
pub struct Scripts {
    by_key: HashMap<(String, String), Vec<std::sync::Arc<ScriptAlert>>>,
}

impl Scripts {
    pub fn replace_all(&mut self, all: Vec<ScriptAlert>) {
        self.by_key.clear();
        for a in all {
            self.insert(a);
        }
    }

    pub fn replace_user(&mut self, user_id: &str, alerts: Vec<ScriptAlert>) {
        for list in self.by_key.values_mut() {
            list.retain(|a| a.user_id != user_id);
        }
        self.by_key.retain(|_, l| !l.is_empty());
        for a in alerts {
            self.insert(a);
        }
    }

    fn insert(&mut self, a: ScriptAlert) {
        self.by_key
            .entry((a.ticker.clone(), a.interval.clone()))
            .or_default()
            .push(std::sync::Arc::new(a));
    }

    /// Redis channels whose closed bars some script alert needs, other than `1m` (the price
    /// stream already carries every `1m` bar).
    pub fn channels(&self) -> std::collections::HashSet<String> {
        self.by_key
            .keys()
            .filter(|(_, interval)| interval != "1m")
            .map(|(ticker, interval)| format!("bars:{ticker}:{interval}"))
            .collect()
    }

    /// Alerts watching closes of this ticker and interval.
    pub fn watching(&self, ticker: &str, interval: &str) -> Vec<std::sync::Arc<ScriptAlert>> {
        self.by_key
            .get(&(ticker.to_owned(), interval.to_owned()))
            .cloned()
            .unwrap_or_default()
    }

    /// Fired once: leaves the set (the database marks it triggered).
    pub fn remove(&mut self, id: &str) {
        for list in self.by_key.values_mut() {
            list.retain(|a| a.id != id);
        }
        self.by_key.retain(|_, l| !l.is_empty());
    }

    pub fn len(&self) -> usize {
        self.by_key.values().map(Vec::len).sum()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn alert(src: &str) -> ScriptAlert {
        ScriptAlert {
            id: "a".into(),
            user_id: "u".into(),
            ticker: "X:Y".into(),
            interval: "1h".into(),
            compiled: lang::check(src).unwrap(),
            inputs: vec![],
            alert_index: 0,
            message: String::new(),
            once: true,
            webhook_url: None,
            webhook_secret: String::new(),
        }
    }

    fn bar(time: i64, close: f64) -> Bar {
        Bar {
            time,
            open: close - 1.0,
            high: close + 1.0,
            low: close - 2.0,
            close,
            volume: 1.0,
        }
    }

    #[test]
    fn fires_only_when_the_condition_holds_on_the_closed_bar() {
        let a = alert("indicator \"x\"\nalert(ta.crossover(close, 10), \"up\")");
        let mut h = History::default();
        for (i, c) in [8.0, 9.0, 9.5].iter().enumerate() {
            h.push(bar(i64::try_from(i).unwrap() * 3600, *c));
        }
        assert!(!a.fires_on_last(&h));
        h.merge_last(bar(3 * 3600, 10.5));
        assert!(a.fires_on_last(&h));
        // The next closed bar no longer crosses.
        h.merge_last(bar(4 * 3600, 11.0));
        assert!(!a.fires_on_last(&h));
    }

    #[test]
    fn slow_averages_get_enough_history() {
        let bars = |src| alert(src).history_bars();
        assert_eq!(
            bars("indicator \"x\"\nalert(close > ta.sma(close, 20), \"m\")"),
            500
        );
        assert!(bars("indicator \"x\"\nalert(close > ta.ema(close, 400), \"m\")") >= 3_200);
        assert_eq!(
            bars("indicator \"x\"\nalert(close > ta.ema(close, 5000), \"m\")"),
            10_000
        );
    }

    #[test]
    fn merge_replaces_a_lagging_stored_bar() {
        let mut h = History::default();
        h.push(bar(0, 1.0));
        h.push(bar(60, 2.0));
        h.merge_last(bar(60, 5.0));
        assert_eq!(h.close, vec![1.0, 5.0]);
        h.merge_last(bar(120, 6.0));
        assert_eq!(h.len(), 3);
    }

    #[test]
    fn indexes_by_ticker_and_interval_and_user() {
        let mut s = Scripts::default();
        s.replace_all(vec![alert("indicator \"x\"\nalert(close > 1, \"m\")")]);
        assert_eq!(s.watching("X:Y", "1h").len(), 1);
        assert!(s.watching("X:Y", "4h").is_empty());
        s.replace_user("u", vec![]);
        assert!(s.is_empty());
    }

    #[test]
    fn quiet_minutes_are_flat_bars_but_long_holes_stay() {
        let mut h = History::default();
        let day = 86_400;
        for (time, close) in [(0, 1.0), (180, 2.0), (2 * day, 3.0)] {
            h.push(Bar {
                time,
                open: close,
                high: close,
                low: close,
                close,
                volume: 5.0,
            });
        }
        let f = h.fill_quiet(60, 2 * day + 120);
        assert_eq!(f.time, [0.0, 60.0, 120.0, 180.0, 172_800.0, 172_860.0]);
        assert_eq!(f.close, [1.0, 1.0, 1.0, 2.0, 3.0, 3.0]);
        assert_eq!(f.volume, [5.0, 0.0, 0.0, 5.0, 5.0, 0.0]);
    }
}
