use crate::{ParamError, check_lengths, check_period};

/// Wilder's Average True Range. TR is undefined on the first bar (no previous close), so
/// the first ATR is at index `period`: the mean of TR[1..=period], then Wilder-smoothed (TA-Lib).
///
/// # Errors
/// [`ParamError::ZeroPeriod`] or [`ParamError::LengthMismatch`].
pub fn atr(
    high: &[f64],
    low: &[f64],
    close: &[f64],
    period: usize,
) -> Result<Vec<f64>, ParamError> {
    check_period(period)?;
    check_lengths(close.len(), &[high.len(), low.len()])?;
    let len = close.len();
    let mut out = vec![f64::NAN; len];
    if len <= period {
        return Ok(out);
    }
    let tr = |i: usize| {
        let pc = close[i - 1];
        (high[i] - low[i])
            .max((high[i] - pc).abs())
            .max((low[i] - pc).abs())
    };
    let n = period as f64;
    let mut value = (1..=period).map(tr).sum::<f64>() / n;
    out[period] = value;
    for (i, slot) in out.iter_mut().enumerate().skip(period + 1) {
        value = (value * (n - 1.0) + tr(i)) / n;
        *slot = value;
    }
    Ok(out)
}
