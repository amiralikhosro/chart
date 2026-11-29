//! Indicator engine. One implementation powers chart rendering (WASM), server-side
//! alerts, screeners and backtests so results never drift between them.
//!
//! Every indicator is *streaming*: `next` is O(1) per bar so realtime updates never
//! recompute history. Batch helpers wrap the streaming form and emit `NaN` during warm-up.

mod ema;
mod sma;

pub use ema::Ema;
pub use sma::Sma;

/// A stateful, incremental indicator over a single input series.
pub trait Indicator {
    /// Feed the next value; returns `None` until the indicator has warmed up.
    fn next(&mut self, value: f64) -> Option<f64>;
    /// Clear all state, as if newly constructed.
    fn reset(&mut self);
}

/// Error for invalid indicator parameters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParamError {
    ZeroPeriod,
}

impl std::fmt::Display for ParamError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ZeroPeriod => f.write_str("period must be greater than zero"),
        }
    }
}

impl std::error::Error for ParamError {}

/// Run an indicator over a full series; warm-up positions are `NaN`.
pub fn run<I: Indicator>(mut indicator: I, values: &[f64]) -> Vec<f64> {
    values
        .iter()
        .map(|&v| indicator.next(v).unwrap_or(f64::NAN))
        .collect()
}

/// Simple moving average over `values`.
///
/// # Errors
/// Returns [`ParamError::ZeroPeriod`] if `period == 0`.
pub fn sma(values: &[f64], period: usize) -> Result<Vec<f64>, ParamError> {
    Ok(run(Sma::new(period)?, values))
}

/// Exponential moving average over `values` (seeded with the SMA of the first `period` values).
///
/// # Errors
/// Returns [`ParamError::ZeroPeriod`] if `period == 0`.
pub fn ema(values: &[f64], period: usize) -> Result<Vec<f64>, ParamError> {
    Ok(run(Ema::new(period)?, values))
}
