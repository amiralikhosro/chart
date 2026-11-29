//! Market sessions: OHLC and average price of each session occurrence.
//!
//! Which bars belong to which session is calendar/time-zone work done by the caller
//! (the browser has the IANA time-zone database); this module only aggregates.

use crate::ParamError;

/// One occurrence of a session (e.g. London on one day).
#[derive(Debug, Clone, PartialEq)]
pub struct SessionRange {
    /// First and last bar index (inclusive).
    pub start: usize,
    pub end: usize,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    /// Mean typical price `(H+L+C)/3` of the session's bars.
    pub average: f64,
}

/// Groups runs of consecutive bars with the same occurrence id (`ids[i] >= 0`; negative =
/// outside every occurrence) into [`SessionRange`]s, oldest first.
///
/// # Errors
/// [`ParamError::LengthMismatch`] when the input slices differ in length.
pub fn session_ranges(
    open: &[f64],
    high: &[f64],
    low: &[f64],
    close: &[f64],
    ids: &[i64],
) -> Result<Vec<SessionRange>, ParamError> {
    let n = ids.len();
    if open.len() != n || high.len() != n || low.len() != n || close.len() != n {
        return Err(ParamError::LengthMismatch);
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < n {
        let id = ids[i];
        if id < 0 {
            i += 1;
            continue;
        }
        let start = i;
        let (mut hi, mut lo, mut sum) = (f64::NEG_INFINITY, f64::INFINITY, 0.0);
        while i < n && ids[i] == id {
            hi = hi.max(high[i]);
            lo = lo.min(low[i]);
            sum += (high[i] + low[i] + close[i]) / 3.0;
            i += 1;
        }
        let end = i - 1;
        #[allow(clippy::cast_precision_loss)]
        let count = (end - start + 1) as f64;
        out.push(SessionRange {
            start,
            end,
            open: open[start],
            high: hi,
            low: lo,
            close: close[end],
            average: sum / count,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_runs_and_skips_bars_outside_sessions() {
        let open = [1.0, 2.0, 3.0, 4.0, 5.0];
        let high = [2.0, 6.0, 4.0, 5.0, 9.0];
        let low = [0.5, 1.0, 2.0, 3.0, 4.0];
        let close = [1.5, 3.0, 3.5, 4.5, 6.0];
        let runs = session_ranges(&open, &high, &low, &close, &[-1, 7, 7, -1, 8]).unwrap();
        assert_eq!(runs.len(), 2);
        let first = &runs[0];
        assert_eq!((first.start, first.end), (1, 2));
        assert_eq!(
            (first.open, first.high, first.low, first.close),
            (2.0, 6.0, 1.0, 3.5)
        );
        let want = f64::midpoint((6.0 + 1.0 + 3.0) / 3.0, (4.0 + 2.0 + 3.5) / 3.0);
        assert!((first.average - want).abs() < 1e-12);
        assert_eq!((runs[1].start, runs[1].end), (4, 4));
        assert!(session_ranges(&open, &high, &low, &close, &[0]).is_err());
    }
}
