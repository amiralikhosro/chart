use crate::{Indicator, ParamError, Sma};

/// Exponential moving average, `alpha = 2 / (period + 1)`, seeded with the SMA of the
/// first `period` inputs (TA-Lib convention), so the first output is at index `period - 1`.
#[derive(Debug, Clone)]
pub struct Ema {
    alpha: f64,
    seed: Sma,
    value: Option<f64>,
}

impl Ema {
    /// # Errors
    /// Returns [`ParamError::ZeroPeriod`] if `period == 0`.
    pub fn new(period: usize) -> Result<Self, ParamError> {
        Ok(Self {
            alpha: 2.0 / (period as f64 + 1.0),
            seed: Sma::new(period)?,
            value: None,
        })
    }
}

impl Indicator for Ema {
    fn next(&mut self, input: f64) -> Option<f64> {
        self.value = match self.value {
            Some(prev) => Some(prev + self.alpha * (input - prev)),
            None => self.seed.next(input),
        };
        self.value
    }

    fn reset(&mut self) {
        self.seed.reset();
        self.value = None;
    }
}

#[cfg(test)]
mod tests {
    use approx::assert_relative_eq;

    use crate::ema;

    #[test]
    fn seeds_with_sma_then_smooths() {
        // period 3 → alpha 0.5; seed = mean(1,2,3) = 2; then 2 + 0.5*(4-2) = 3; 3 + 0.5*(5-3) = 4
        let out = ema(&[1.0, 2.0, 3.0, 4.0, 5.0, 10.0], 3).unwrap();
        assert!(out[0].is_nan() && out[1].is_nan());
        assert_relative_eq!(out[2], 2.0);
        assert_relative_eq!(out[3], 3.0);
        assert_relative_eq!(out[4], 4.0);
        assert_relative_eq!(out[5], 7.0);
    }

    #[test]
    fn period_one_is_identity() {
        let input = [3.0, 1.5, 9.0];
        assert_eq!(ema(&input, 1).unwrap(), input.to_vec());
    }
}
