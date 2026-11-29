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
    Window {
        n: usize,
        buf: VecDeque<f64>,
        kind: TaKind,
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
    /// highestbars/lowestbars: the last n inputs.
    ExtremeBars {
        n: usize,
        buf: VecDeque<f64>,
        high: bool,
    },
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
            TaKind::Stdev | TaKind::Highest | TaKind::Lowest => Self::Window {
                n,
                buf: VecDeque::with_capacity(n),
                kind,
            },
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
            TaKind::HighestBars | TaKind::LowestBars => Self::ExtremeBars {
                n,
                buf: VecDeque::with_capacity(n),
                high: kind == TaKind::HighestBars,
            },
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
            Self::Window { n, buf, kind } => {
                if x.is_nan() {
                    return f64::NAN;
                }
                buf.push_back(x);
                if buf.len() > *n {
                    buf.pop_front();
                }
                if buf.len() < *n {
                    return f64::NAN;
                }
                match kind {
                    TaKind::Highest => buf.iter().copied().fold(f64::NEG_INFINITY, f64::max),
                    TaKind::Lowest => buf.iter().copied().fold(f64::INFINITY, f64::min),
                    _ => {
                        let len = *n as f64;
                        let mean = buf.iter().sum::<f64>() / len;
                        (buf.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / len).sqrt()
                    }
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
            Self::ExtremeBars { n, buf, high } => {
                if x.is_nan() {
                    return f64::NAN;
                }
                buf.push_back(x);
                if buf.len() > *n {
                    buf.pop_front();
                }
                if buf.len() < *n {
                    return f64::NAN;
                }
                // Newest first, so ties report the most recent bar.
                let mut best = 0;
                for (ago, &v) in buf.iter().rev().enumerate() {
                    let b = buf[buf.len() - 1 - best];
                    if (*high && v > b) || (!*high && v < b) {
                        best = ago;
                    }
                }
                #[allow(clippy::cast_precision_loss)]
                let ago = best as f64;
                ago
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
