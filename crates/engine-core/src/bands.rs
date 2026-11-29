use crate::{ParamError, check_period};

/// Bollinger Bands, one value per input bar.
#[derive(Debug, Clone, PartialEq)]
pub struct Bands {
    pub middle: Vec<f64>,
    pub upper: Vec<f64>,
    pub lower: Vec<f64>,
}

/// Bollinger Bands: SMA(period) ± k·σ with the population standard deviation (TA-Lib default).
/// σ is computed per window around its own mean (two-pass) for numerical stability.
///
/// # Errors
/// [`ParamError::ZeroPeriod`] if `period == 0`.
pub fn bollinger(values: &[f64], period: usize, k: f64) -> Result<Bands, ParamError> {
    check_period(period)?;
    let len = values.len();
    let mut out = Bands {
        middle: vec![f64::NAN; len],
        upper: vec![f64::NAN; len],
        lower: vec![f64::NAN; len],
    };
    let n = period as f64;
    for (end, window) in values
        .windows(period)
        .enumerate()
        .map(|(i, w)| (i + period - 1, w))
    {
        let mean = window.iter().sum::<f64>() / n;
        let sd = (window.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / n).sqrt();
        out.middle[end] = mean;
        out.upper[end] = mean + k * sd;
        out.lower[end] = mean - k * sd;
    }
    Ok(out)
}
