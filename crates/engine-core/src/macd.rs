use crate::{Ema, Indicator, ParamError};

/// MACD line, signal line and histogram, one value per input bar.
#[derive(Debug, Clone, PartialEq)]
pub struct Macd {
    pub macd: Vec<f64>,
    pub signal: Vec<f64>,
    pub histogram: Vec<f64>,
}

/// MACD with SMA-seeded EMAs. The fast EMA starts at its own warm-up (TA-Lib re-seeds it at
/// the slow lookback, so the first values differ there and converge afterwards).
///
/// # Errors
/// [`ParamError::ZeroPeriod`] if any period is zero.
pub fn macd(values: &[f64], fast: usize, slow: usize, signal: usize) -> Result<Macd, ParamError> {
    let (mut f, mut s, mut sig) = (Ema::new(fast)?, Ema::new(slow)?, Ema::new(signal)?);
    let mut out = Macd {
        macd: Vec::with_capacity(values.len()),
        signal: Vec::with_capacity(values.len()),
        histogram: Vec::with_capacity(values.len()),
    };
    for &v in values {
        let line = match (f.next(v), s.next(v)) {
            (Some(a), Some(b)) => Some(a - b),
            _ => None,
        };
        // The signal EMA only sees defined MACD values, so it seeds on the first `signal` of them.
        let sg = line.and_then(|m| sig.next(m));
        out.macd.push(line.unwrap_or(f64::NAN));
        out.signal.push(sg.unwrap_or(f64::NAN));
        out.histogram.push(match (line, sg) {
            (Some(m), Some(s)) => m - s,
            _ => f64::NAN,
        });
    }
    Ok(out)
}
