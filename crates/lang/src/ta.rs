//! Per-call-site TA state. na inputs return na and leave the state untouched.

use std::collections::VecDeque;

use engine_core::{Ema, Indicator, Rsi, Sma, Wma};

use crate::compile::TaKind;

/// Longest window any `ta.*` call keeps (lengths above are clamped). Bounds the memory and
/// per-bar work of scripts from other users; far beyond any practical indicator period.
pub const MAX_LENGTH: usize = 5_000;

pub enum TaState {
    Sma(Sma),
    Ema(Ema),
    Wma(Wma),
    Rsi(Rsi),
    Rma {
        n: usize,
        seed: Sma,
        value: Option<f64>,
    },
    Stdev(RollingStdev),
    /// highest/lowest and how many bars ago (highestbars/lowestbars).
    Extreme {
        n: usize,
        /// Values seen so far (na inputs don't count).
        seen: usize,
        /// (index, value) that can still become the extreme, best first: amortized O(1)
        /// per bar however long the window is.
        best: VecDeque<(usize, f64)>,
        high: bool,
        ago: bool,
    },
    /// change/roc: the last n+1 inputs.
    Lag {
        n: usize,
        buf: VecDeque<f64>,
        roc: bool,
    },
    Tr {
        prev_close: Option<f64>,
    },
    Atr {
        tr: Box<TaState>,
        rma: Box<TaState>,
    },
    Cum(f64),
    Cross {
        prev: Option<(f64, f64)>,
        kind: TaKind,
    },
    /// Pivot high/low: the last left + right + 1 inputs; the candidate sits at `left`.
    Pivot {
        left: usize,
        right: usize,
        buf: VecDeque<f64>,
        high: bool,
    },
}

/// Count, mean and summed squared deviations of a run of values; two of them merge exactly.
#[derive(Debug, Clone, Copy, Default)]
struct Moments {
    n: f64,
    mean: f64,
    m2: f64,
}

impl Moments {
    const fn of(x: f64) -> Self {
        Self {
            n: 1.0,
            mean: x,
            m2: 0.0,
        }
    }

    fn merge(self, o: Self) -> Self {
        let n = self.n + o.n;
        if n == 0.0 {
            return self;
        }
        let d = o.mean - self.mean;
        Self {
            n,
            mean: self.mean + d * o.n / n,
            m2: self.m2 + o.m2 + d * d * self.n * o.n / n,
        }
    }
}

/// Population standard deviation of the last `n` values. A queue of two stacks: nothing is
/// ever subtracted, so it neither rescans the window nor drifts.
pub struct RollingStdev {
    n: usize,
    /// Moments from each older value to the end of the older half; the oldest is on top.
    older: Vec<Moments>,
    newer: Vec<f64>,
    newer_moments: Moments,
}

impl RollingStdev {
    const fn new(n: usize) -> Self {
        Self {
            n,
            older: Vec::new(),
            newer: Vec::new(),
            newer_moments: Moments {
                n: 0.0,
                mean: 0.0,
                m2: 0.0,
            },
        }
    }

    fn next(&mut self, x: f64) -> Option<f64> {
        if self.older.len() + self.newer.len() == self.n {
            if self.older.is_empty() {
                let mut m = Moments::default();
                for v in self.newer.drain(..).rev() {
                    m = Moments::of(v).merge(m);
                    self.older.push(m);
                }
                self.newer_moments = Moments::default();
            }
            self.older.pop();
        }
        self.newer.push(x);
        self.newer_moments = self.newer_moments.merge(Moments::of(x));
        if self.older.len() + self.newer.len() < self.n {
            return None;
        }
        let m = self
            .older
            .last()
            .copied()
            .unwrap_or_default()
            .merge(self.newer_moments);
        Some((m.m2 / m.n).sqrt())
    }
}

impl TaState {
    /// # Panics
    /// Never: lengths are clamped to at least 1 before constructing engine indicators.
    #[must_use]
    pub fn new(kind: TaKind, length: f64, length2: f64) -> Self {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let whole = |v: f64| (v.max(1.0).round() as usize).min(MAX_LENGTH);
        let n = whole(length);
        let sma = || Sma::new(n).expect("n >= 1");
        match kind {
            TaKind::Sma => Self::Sma(sma()),
            TaKind::Ema => Self::Ema(Ema::new(n).expect("n >= 1")),
            TaKind::Wma => Self::Wma(Wma::new(n).expect("n >= 1")),
            TaKind::Rsi => Self::Rsi(Rsi::new(n).expect("n >= 1")),
            TaKind::Rma => Self::Rma {
                n,
                seed: sma(),
                value: None,
            },
            TaKind::Stdev => Self::Stdev(RollingStdev::new(n)),
            TaKind::Highest | TaKind::Lowest | TaKind::HighestBars | TaKind::LowestBars => {
                Self::Extreme {
                    n,
                    seen: 0,
                    best: VecDeque::new(),
                    high: matches!(kind, TaKind::Highest | TaKind::HighestBars),
                    ago: matches!(kind, TaKind::HighestBars | TaKind::LowestBars),
                }
            }
            TaKind::Change | TaKind::Roc => Self::Lag {
                n,
                buf: VecDeque::with_capacity(n + 1),
                roc: kind == TaKind::Roc,
            },
            TaKind::Tr => Self::Tr { prev_close: None },
            TaKind::Atr => Self::Atr {
                tr: Box::new(Self::Tr { prev_close: None }),
                rma: Box::new(Self::Rma {
                    n,
                    seed: sma(),
                    value: None,
                }),
            },
            TaKind::Cum => Self::Cum(0.0),
            TaKind::Crossover | TaKind::Crossunder | TaKind::Cross => {
                Self::Cross { prev: None, kind }
            }
            TaKind::PivotHigh | TaKind::PivotLow => {
                // Capped so the window stays small however the script is written.
                let (left, right) = (n.min(500), whole(length2).min(500));
                Self::Pivot {
                    left,
                    right,
                    buf: VecDeque::with_capacity(left + right + 1),
                    high: kind == TaKind::PivotHigh,
                }
            }
        }
    }

    /// `args`: series arguments in parameter order. `hlc`: (high, low, close) of the bar.
    pub fn next(&mut self, args: &[f64], hlc: (f64, f64, f64)) -> f64 {
        let x = args.first().copied().unwrap_or(f64::NAN);
        match self {
            Self::Sma(s) => feed(s, x),
            Self::Ema(s) => feed(s, x),
            Self::Wma(s) => feed(s, x),
            Self::Rsi(s) => feed(s, x),
            Self::Rma { n, seed, value } => {
                if x.is_nan() {
                    return f64::NAN;
                }
                *value = match *value {
                    Some(prev) => Some(prev + (x - prev) / *n as f64),
                    None => seed.next(x),
                };
                value.unwrap_or(f64::NAN)
            }
            Self::Stdev(w) => {
                if x.is_nan() {
                    return f64::NAN;
                }
                w.next(x).unwrap_or(f64::NAN)
            }
            Self::Extreme {
                n,
                seen,
                best,
                high,
                ago,
            } => {
                if x.is_nan() {
                    return f64::NAN;
                }
                // Equal values: the newest wins, as `highestbars` reports.
                while best
                    .back()
                    .is_some_and(|&(_, v)| if *high { v <= x } else { v >= x })
                {
                    best.pop_back();
                }
                best.push_back((*seen, x));
                *seen += 1;
                if best[0].0 + *n < *seen {
                    best.pop_front();
                }
                if *seen < *n {
                    return f64::NAN;
                }
                if *ago {
                    (*seen - 1 - best[0].0) as f64
                } else {
                    best[0].1
                }
            }
            Self::Lag { n, buf, roc } => {
                if x.is_nan() {
                    return f64::NAN;
                }
                buf.push_back(x);
                if buf.len() > *n + 1 {
                    buf.pop_front();
                }
                if buf.len() < *n + 1 {
                    return f64::NAN;
                }
                let old = buf[0];
                if *roc {
                    if old == 0.0 {
                        f64::NAN
                    } else {
                        100.0 * (x - old) / old
                    }
                } else {
                    x - old
                }
            }
            Self::Tr { prev_close } => {
                let (h, l, c) = hlc;
                let tr = match *prev_close {
                    Some(pc) => (h - l).max((h - pc).abs()).max((l - pc).abs()),
                    None => h - l,
                };
                *prev_close = Some(c);
                tr
            }
            Self::Atr { tr, rma } => {
                // TA-Lib/engine-core convention: the first bar has no previous close, so its
                // TR is left out of the average (ta.tr() alone still returns high - low).
                let first = matches!(**tr, Self::Tr { prev_close: None });
                let t = tr.next(&[], hlc);
                rma.next(&[if first { f64::NAN } else { t }], hlc)
            }
            Self::Cum(sum) => {
                if !x.is_nan() {
                    *sum += x;
                }
                *sum
            }
            Self::Cross { prev, kind } => {
                let y = args.get(1).copied().unwrap_or(f64::NAN);
                if x.is_nan() || y.is_nan() {
                    return 0.0;
                }
                let crossed = match *prev {
                    Some((pa, pb)) => {
                        let up = pa <= pb && x > y;
                        let down = pa >= pb && x < y;
                        match kind {
                            TaKind::Crossover => up,
                            TaKind::Crossunder => down,
                            _ => up || down,
                        }
                    }
                    None => false,
                };
                *prev = Some((x, y));
                f64::from(u8::from(crossed))
            }
            Self::Pivot {
                left,
                right,
                buf,
                high,
            } => {
                if x.is_nan() {
                    return f64::NAN;
                }
                buf.push_back(x);
                if buf.len() > *left + *right + 1 {
                    buf.pop_front();
                }
                if buf.len() < *left + *right + 1 {
                    return f64::NAN;
                }
                let c = buf[*left];
                // Strictly beyond the bars before, at least as far as the bars after: of
                // equal tops, the first one is the pivot.
                let mut before = buf.range(..*left);
                let mut after = buf.range(*left + 1..);
                let is_pivot = if *high {
                    before.all(|&v| c > v) && after.all(|&v| c >= v)
                } else {
                    before.all(|&v| c < v) && after.all(|&v| c <= v)
                };
                if is_pivot { c } else { f64::NAN }
            }
        }
    }
}

fn feed<I: Indicator>(ind: &mut I, x: f64) -> f64 {
    if x.is_nan() {
        f64::NAN
    } else {
        ind.next(x).unwrap_or(f64::NAN)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The definitions, rescanning the window on every bar.
    fn naive(kind: TaKind, w: &[f64]) -> f64 {
        let newest = |f: fn(f64, f64) -> bool| {
            let mut best = w.len() - 1;
            for i in (0..w.len()).rev() {
                if f(w[i], w[best]) {
                    best = i;
                }
            }
            best
        };
        let len = w.len() as f64;
        match kind {
            TaKind::Highest => w[newest(|a, b| a > b)],
            TaKind::Lowest => w[newest(|a, b| a < b)],
            TaKind::HighestBars => (w.len() - 1 - newest(|a, b| a > b)) as f64,
            TaKind::LowestBars => (w.len() - 1 - newest(|a, b| a < b)) as f64,
            _ => {
                let mean = w.iter().sum::<f64>() / len;
                (w.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / len).sqrt()
            }
        }
    }

    #[test]
    fn windows_match_their_definitions() {
        // Coarse steps give ties; the flat stretch must have a deviation of exactly 0.
        let mut seed = 7u64;
        let xs: Vec<f64> = (0..3_000)
            .map(|i| {
                seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
                if (1_000..1_400).contains(&i) {
                    0.1
                } else {
                    50_000.0 + ((seed >> 33) % 40) as f64 * 0.25
                }
            })
            .collect();
        for kind in [
            TaKind::Highest,
            TaKind::Lowest,
            TaKind::HighestBars,
            TaKind::LowestBars,
            TaKind::Stdev,
        ] {
            for n in [1, 2, 14, 200] {
                let mut s = TaState::new(kind, n as f64, 1.0);
                for (i, &x) in xs.iter().enumerate() {
                    let got = s.next(&[x], (x, x, x));
                    if i + 1 < n {
                        assert!(got.is_nan());
                        continue;
                    }
                    let want = naive(kind, &xs[i + 1 - n..=i]);
                    assert!(
                        (got - want).abs() < 1e-9,
                        "{kind:?}({n}) bar {i}: {got} {want}"
                    );
                }
            }
        }
        let mut s = TaState::new(TaKind::Stdev, 20.0, 1.0);
        let flat = (0..50).map(|_| s.next(&[0.1], (0.0, 0.0, 0.0))).last();
        assert_eq!(flat, Some(0.0));
    }
}
