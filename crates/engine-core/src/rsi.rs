use crate::{Indicator, ParamError, check_period};

/// Wilder's RSI. First value after `period` changes (index `period`), seeded with the
/// simple mean of the first `period` gains/losses, then Wilder-smoothed.
#[derive(Debug, Clone)]
pub struct Rsi {
    period: usize,
    prev: Option<f64>,
    seen: usize,
    gain: f64,
    loss: f64,
}

impl Rsi {
    /// # Errors
    /// [`ParamError::ZeroPeriod`] if `period == 0`.
    pub fn new(period: usize) -> Result<Self, ParamError> {
        check_period(period)?;
        Ok(Self {
            period,
            prev: None,
            seen: 0,
            gain: 0.0,
            loss: 0.0,
        })
    }

    fn value(&self) -> f64 {
        if self.loss == 0.0 {
            if self.gain > 0.0 { 100.0 } else { 0.0 }
        } else {
            100.0 - 100.0 / (1.0 + self.gain / self.loss)
        }
    }
}

impl Indicator for Rsi {
    fn next(&mut self, value: f64) -> Option<f64> {
        let prev = self.prev.replace(value)?;
        let change = value - prev;
        let (up, down) = (change.max(0.0), (-change).max(0.0));
        let n = self.period as f64;
        self.seen += 1;
        if self.seen <= self.period {
            self.gain += up / n;
            self.loss += down / n;
            return (self.seen == self.period).then(|| self.value());
        }
        self.gain = (self.gain * (n - 1.0) + up) / n;
        self.loss = (self.loss * (n - 1.0) + down) / n;
        Some(self.value())
    }

    fn reset(&mut self) {
        self.prev = None;
        self.seen = 0;
        self.gain = 0.0;
        self.loss = 0.0;
    }
}
