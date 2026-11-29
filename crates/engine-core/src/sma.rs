use std::collections::VecDeque;

use crate::{Indicator, ParamError};

/// Simple moving average with an O(1) running sum.
#[derive(Debug, Clone)]
pub struct Sma {
    period: usize,
    window: VecDeque<f64>,
    sum: f64,
}

impl Sma {
    /// # Errors
    /// Returns [`ParamError::ZeroPeriod`] if `period == 0`.
    pub fn new(period: usize) -> Result<Self, ParamError> {
        if period == 0 {
            return Err(ParamError::ZeroPeriod);
        }
        Ok(Self {
            period,
            window: VecDeque::with_capacity(period),
            sum: 0.0,
        })
    }
}

impl Indicator for Sma {
    fn next(&mut self, value: f64) -> Option<f64> {
        self.window.push_back(value);
        self.sum += value;
        if self.window.len() > self.period {
            self.sum -= self.window.pop_front().unwrap_or(0.0);
        }
        (self.window.len() == self.period).then(|| self.sum / self.period as f64)
    }

    fn reset(&mut self) {
        self.window.clear();
        self.sum = 0.0;
    }
}

#[cfg(test)]
mod tests {
    use approx::assert_relative_eq;

    use super::*;
    use crate::sma;

    #[test]
    fn rejects_zero_period() {
        assert_eq!(Sma::new(0).unwrap_err(), ParamError::ZeroPeriod);
    }

    #[test]
    fn matches_hand_computed_values() {
        let out = sma(&[1.0, 2.0, 3.0, 4.0, 5.0], 3).unwrap();
        assert!(out[0].is_nan() && out[1].is_nan());
        assert_relative_eq!(out[2], 2.0);
        assert_relative_eq!(out[3], 3.0);
        assert_relative_eq!(out[4], 4.0);
    }

    #[test]
    fn reset_clears_state() {
        let mut s = Sma::new(2).unwrap();
        s.next(10.0);
        s.next(20.0);
        s.reset();
        assert_eq!(s.next(1.0), None);
        assert_eq!(s.next(3.0), Some(2.0));
    }
}
