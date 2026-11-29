use crate::{ParamError, check_lengths};

/// On-balance volume. Starts at the first bar's volume (TA-Lib).
///
/// # Errors
/// [`ParamError::LengthMismatch`].
pub fn obv(close: &[f64], volume: &[f64]) -> Result<Vec<f64>, ParamError> {
    check_lengths(close.len(), &[volume.len()])?;
    let mut out = Vec::with_capacity(close.len());
    let mut acc = 0.0;
    for i in 0..close.len() {
        acc = if i == 0 {
            volume[0]
        } else if close[i] > close[i - 1] {
            acc + volume[i]
        } else if close[i] < close[i - 1] {
            acc - volume[i]
        } else {
            acc
        };
        out.push(acc);
    }
    Ok(out)
}

const DAY: i64 = 86_400;

/// Session VWAP of the typical price (H+L+C)/3, reset at each UTC day start (`time` in UNIX
/// seconds). `NaN` while the session has no volume. Meaningless for ≥ 1D bars, where every
/// bar is its own session.
///
/// # Errors
/// [`ParamError::LengthMismatch`].
pub fn vwap(
    time: &[i64],
    high: &[f64],
    low: &[f64],
    close: &[f64],
    volume: &[f64],
) -> Result<Vec<f64>, ParamError> {
    check_lengths(
        close.len(),
        &[time.len(), high.len(), low.len(), volume.len()],
    )?;
    let mut out = Vec::with_capacity(close.len());
    let (mut day, mut pv, mut vol) = (i64::MIN, 0.0, 0.0);
    for i in 0..close.len() {
        let d = time[i].div_euclid(DAY);
        if d != day {
            (day, pv, vol) = (d, 0.0, 0.0);
        }
        pv += (high[i] + low[i] + close[i]) / 3.0 * volume[i];
        vol += volume[i];
        out.push(if vol > 0.0 { pv / vol } else { f64::NAN });
    }
    Ok(out)
}
