use std::collections::VecDeque;

use crate::{Indicator, ParamError, check_period};

/// Linearly weighted moving average (weights 1..=n, newest heaviest), O(1) per bar.
#[derive(Debug, Clone)]
pub struct Wma {
    period: usize,
    window: VecDeque<f64>,
    sum: f64,
    weighted: f64,
}

impl Wma {
    /// # Errors
    /// [`ParamError::ZeroPeriod`] if `period == 0`.
    pub fn new(period: usize) -> Result<Self, ParamError> {
        check_period(period)?;
        Ok(Self {
            period,
            window: VecDeque::with_capacity(period + 1),
            sum: 0.0,
            weighted: 0.0,
        })
    }
}

impl Indicator for Wma {
    fn next(&mut self, value: f64) -> Option<f64> {
        let n = self.period as f64;
        if self.window.len() < self.period {
            self.window.push_back(value);
            self.sum += value;
            self.weighted += value * self.window.len() as f64;
        } else {
            // Every weight drops by one (subtract the old sum), the new value enters at weight n.
            self.weighted += n * value - self.sum;
            self.sum += value - self.window.pop_front().unwrap_or(0.0);
            self.window.push_back(value);
        }
        (self.window.len() == self.period).then(|| self.weighted / (n * (n + 1.0) / 2.0))
    }

    fn reset(&mut self) {
        self.window.clear();
        self.sum = 0.0;
        self.weighted = 0.0;
    }
}
