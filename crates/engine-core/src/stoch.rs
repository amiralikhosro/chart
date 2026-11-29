use crate::{Indicator, ParamError, Sma, check_lengths, check_period};

/// Slow stochastic %K and %D.
#[derive(Debug, Clone, PartialEq)]
pub struct Stochastic {
    pub k: Vec<f64>,
    pub d: Vec<f64>,
}

/// Stochastic oscillator: fast %K over `k_period` (0 when the window's high equals its low),
/// slow %K = SMA(fast %K, `k_smooth`), %D = SMA(slow %K, `d_period`). (TA-Lib STOCH, SMA types)
///
/// # Errors
/// [`ParamError::ZeroPeriod`] or [`ParamError::LengthMismatch`].
pub fn stochastic(
    high: &[f64],
    low: &[f64],
    close: &[f64],
    k_period: usize,
    k_smooth: usize,
    d_period: usize,
) -> Result<Stochastic, ParamError> {
    check_period(k_period)?;
    check_lengths(close.len(), &[high.len(), low.len()])?;
    let (mut smooth_k, mut smooth_d) = (Sma::new(k_smooth)?, Sma::new(d_period)?);
    let len = close.len();
    let mut out = Stochastic {
        k: vec![f64::NAN; len],
        d: vec![f64::NAN; len],
    };
    for i in k_period.saturating_sub(1)..len {
        let from = i + 1 - k_period;
        let hh = high[from..=i]
            .iter()
            .copied()
            .fold(f64::NEG_INFINITY, f64::max);
        let ll = low[from..=i].iter().copied().fold(f64::INFINITY, f64::min);
        // hh >= ll always, so `<=` means a flat window (TA-Lib returns 0 there).
        let fast = if hh <= ll {
            0.0
        } else {
            100.0 * (close[i] - ll) / (hh - ll)
        };
        if let Some(k) = smooth_k.next(fast) {
            out.k[i] = k;
            if let Some(d) = smooth_d.next(k) {
                out.d[i] = d;
            }
        }
    }
    Ok(out)
}
