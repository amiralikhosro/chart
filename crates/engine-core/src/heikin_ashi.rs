use crate::{ParamError, check_lengths};

/// Struct-of-arrays OHLC.
#[derive(Debug, Clone, PartialEq)]
pub struct Ohlc {
    pub open: Vec<f64>,
    pub high: Vec<f64>,
    pub low: Vec<f64>,
    pub close: Vec<f64>,
}

/// Heikin Ashi transform. Recursive: each open depends on the previous HA bar, so prepending
/// history changes every bar (recompute the whole series, never patch).
///
/// # Errors
/// [`ParamError::LengthMismatch`].
pub fn heikin_ashi(
    open: &[f64],
    high: &[f64],
    low: &[f64],
    close: &[f64],
) -> Result<Ohlc, ParamError> {
    check_lengths(close.len(), &[open.len(), high.len(), low.len()])?;
    let len = close.len();
    let mut out = Ohlc {
        open: Vec::with_capacity(len),
        high: Vec::with_capacity(len),
        low: Vec::with_capacity(len),
        close: Vec::with_capacity(len),
    };
    for i in 0..len {
        let c = (open[i] + high[i] + low[i] + close[i]) / 4.0;
        let o = match (out.open.last(), out.close.last()) {
            (Some(&po), Some(&pc)) => f64::midpoint(po, pc),
            _ => f64::midpoint(open[i], close[i]),
        };
        out.open.push(o);
        out.close.push(c);
        out.high.push(high[i].max(o).max(c));
        out.low.push(low[i].min(o).min(c));
    }
    Ok(out)
}
