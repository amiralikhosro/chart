//! Indicator engine. One implementation powers chart rendering (WASM), server-side
//! alerts, screeners and backtests so results never drift between them.
//!
//! Conventions (seeding, warm-up, variants) are documented per indicator and in
//! `tests/golden/gen.py`, the independent reference that produces the golden fixtures.
//! Batch functions return one value per input bar; warm-up positions are `NaN`.

mod atr;
mod bands;
mod bricks;
mod ema;
mod heikin_ashi;
mod macd;
mod profile;
mod rsi;
mod sessions;
mod sma;
mod stoch;
mod volume;
mod wma;

pub use atr::atr;
pub use bands::{Bands, bollinger};
pub use bricks::{Bricks, kagi, line_break, point_and_figure, range_bars, renko};
pub use ema::Ema;
pub use heikin_ashi::{Ohlc, heikin_ashi};
pub use macd::{Macd, macd};
pub use profile::{VolumeProfile, volume_profile};
pub use rsi::Rsi;
pub use sessions::{SessionRange, session_ranges};
pub use sma::Sma;
pub use stoch::{Stochastic, stochastic};
pub use volume::{obv, vwap};
pub use wma::Wma;

/// A stateful, incremental indicator over a single input series.
pub trait Indicator {
    /// Feed the next value; returns `None` until the indicator has warmed up.
    fn next(&mut self, value: f64) -> Option<f64>;
    /// Clear all state, as if newly constructed.
    fn reset(&mut self);
}

/// Error for invalid indicator parameters or inputs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParamError {
    ZeroPeriod,
    LengthMismatch,
    /// A size (box, reversal, range) that is not a positive finite number.
    NonPositive,
}

impl std::fmt::Display for ParamError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ZeroPeriod => f.write_str("period must be greater than zero"),
            Self::LengthMismatch => f.write_str("input series must have equal lengths"),
            Self::NonPositive => f.write_str("size must be a positive number"),
        }
    }
}

impl std::error::Error for ParamError {}

pub(crate) fn check_period(period: usize) -> Result<(), ParamError> {
    if period == 0 {
        Err(ParamError::ZeroPeriod)
    } else {
        Ok(())
    }
}

pub(crate) fn check_lengths(len: usize, others: &[usize]) -> Result<(), ParamError> {
    if others.iter().all(|&l| l == len) {
        Ok(())
    } else {
        Err(ParamError::LengthMismatch)
    }
}

/// Run an indicator over a full series; warm-up positions are `NaN`.
pub fn run<I: Indicator>(mut indicator: I, values: &[f64]) -> Vec<f64> {
    values
        .iter()
        .map(|&v| indicator.next(v).unwrap_or(f64::NAN))
        .collect()
}

/// Simple moving average.
///
/// # Errors
/// [`ParamError::ZeroPeriod`] if `period == 0`.
pub fn sma(values: &[f64], period: usize) -> Result<Vec<f64>, ParamError> {
    Ok(run(Sma::new(period)?, values))
}

/// Exponential moving average seeded with the SMA of the first `period` values.
///
/// # Errors
/// [`ParamError::ZeroPeriod`] if `period == 0`.
pub fn ema(values: &[f64], period: usize) -> Result<Vec<f64>, ParamError> {
    Ok(run(Ema::new(period)?, values))
}

/// Linearly weighted moving average.
///
/// # Errors
/// [`ParamError::ZeroPeriod`] if `period == 0`.
pub fn wma(values: &[f64], period: usize) -> Result<Vec<f64>, ParamError> {
    Ok(run(Wma::new(period)?, values))
}

/// Wilder's relative strength index.
///
/// # Errors
/// [`ParamError::ZeroPeriod`] if `period == 0`.
pub fn rsi(values: &[f64], period: usize) -> Result<Vec<f64>, ParamError> {
    Ok(run(Rsi::new(period)?, values))
}
