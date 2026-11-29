//! Time-independent chart types: Renko, line break, Kagi, Point & Figure and range bars.
//! Each turns time bars into "bricks" drawn side by side, whatever time they took.
//!
//! Output bars carry the time of the source bar that created them (plus `k` seconds for
//! the k-th brick created by the same source bar, so times stay strictly increasing).
//! Volume accrues to the brick in progress; a source bar that creates bricks gives its
//! accrued volume to the first one it creates. Conventions match `tests/golden/gen.py`.

use crate::{ParamError, check_lengths, check_period};

/// Struct-of-arrays bricks (OHLCV with times).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Bricks {
    pub time: Vec<i64>,
    pub open: Vec<f64>,
    pub high: Vec<f64>,
    pub low: Vec<f64>,
    pub close: Vec<f64>,
    pub volume: Vec<f64>,
}

/// Brick being built: the source bar that created it and OHLCV.
#[derive(Debug, Clone, Copy)]
struct Brick {
    src: usize,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
}

impl Brick {
    fn span(src: usize, open: f64, close: f64, volume: f64) -> Self {
        Self {
            src,
            open,
            high: open.max(close),
            low: open.min(close),
            close,
            volume,
        }
    }
}

fn finish(time: &[i64], bricks: &[Brick]) -> Bricks {
    let mut out = Bricks::default();
    let mut k = 0;
    for (i, b) in bricks.iter().enumerate() {
        k = if i > 0 && bricks[i - 1].src == b.src {
            k + 1
        } else {
            0
        };
        out.time.push(time[b.src] + k);
        out.open.push(b.open);
        out.high.push(b.high);
        out.low.push(b.low);
        out.close.push(b.close);
        out.volume.push(b.volume);
    }
    out
}

fn check_size(size: f64) -> Result<(), ParamError> {
    if size.is_finite() && size > 0.0 {
        Ok(())
    } else {
        Err(ParamError::NonPositive)
    }
}

/// Classic Renko on closes with a fixed box. Bricks are `[top, top + box]` up or
/// `[bottom - box, bottom]` down, where top/bottom are the last brick's (initially the
/// first close): a reversal therefore needs two boxes. Completed bricks only.
///
/// # Errors
/// [`ParamError::NonPositive`] box, [`ParamError::LengthMismatch`].
pub fn renko(
    time: &[i64],
    close: &[f64],
    volume: &[f64],
    box_size: f64,
) -> Result<Bricks, ParamError> {
    check_lengths(close.len(), &[time.len(), volume.len()])?;
    check_size(box_size)?;
    let Some(&first) = close.first() else {
        return Ok(Bricks::default());
    };
    let (mut top, mut bottom) = (first, first);
    let mut bricks: Vec<Brick> = Vec::new();
    let mut acc = 0.0;
    for (i, &c) in close.iter().enumerate() {
        acc += volume[i];
        loop {
            let b = if c >= top + box_size {
                Brick::span(i, top, top + box_size, 0.0)
            } else if c <= bottom - box_size {
                Brick::span(i, bottom, bottom - box_size, 0.0)
            } else {
                break;
            };
            bottom = b.low;
            top = b.high;
            bricks.push(Brick {
                volume: std::mem::take(&mut acc),
                ..b
            });
        }
    }
    Ok(finish(time, &bricks))
}

/// Line break (default 3 lines) on closes. The first line starts at the first close and
/// is drawn when the close differs. A line continues its direction when the close
/// exceeds the last line's close; it reverses when the close passes the extreme of the
/// last `lines` lines. Continuations open at the last close, reversals at the last open.
///
/// # Errors
/// [`ParamError::ZeroPeriod`], [`ParamError::LengthMismatch`].
pub fn line_break(
    time: &[i64],
    close: &[f64],
    volume: &[f64],
    lines: usize,
) -> Result<Bricks, ParamError> {
    check_lengths(close.len(), &[time.len(), volume.len()])?;
    check_period(lines)?;
    let Some(&first) = close.first() else {
        return Ok(Bricks::default());
    };
    let mut out: Vec<Brick> = Vec::new();
    let mut acc = 0.0;
    for (i, &c) in close.iter().enumerate() {
        acc += volume[i];
        let next = match out.last() {
            #[allow(clippy::float_cmp)] // the first line starts at the first different close
            None => (c != first).then_some(first),
            Some(last) => {
                let up = last.close > last.open;
                let window = &out[out.len().saturating_sub(lines)..];
                let hi = window
                    .iter()
                    .map(|b| b.high)
                    .fold(f64::NEG_INFINITY, f64::max);
                let lo = window.iter().map(|b| b.low).fold(f64::INFINITY, f64::min);
                if (up && c > last.close) || (!up && c < last.close) {
                    Some(last.close)
                } else if (up && c < lo) || (!up && c > hi) {
                    Some(last.open)
                } else {
                    None
                }
            }
        };
        if let Some(open) = next {
            out.push(Brick::span(i, open, c, std::mem::take(&mut acc)));
        }
    }
    Ok(finish(time, &out))
}

/// Kagi on closes with an absolute reversal amount. The line extends while price moves
/// its way and turns when price retraces `reversal` from the line's end; the first line
/// starts at the first close and takes the first move's direction. Each line is one bar
/// (open = start, close = end); the last one is still forming.
///
/// # Errors
/// [`ParamError::NonPositive`] reversal, [`ParamError::LengthMismatch`].
pub fn kagi(
    time: &[i64],
    close: &[f64],
    volume: &[f64],
    reversal: f64,
) -> Result<Bricks, ParamError> {
    check_lengths(close.len(), &[time.len(), volume.len()])?;
    check_size(reversal)?;
    let Some(&first) = close.first() else {
        return Ok(Bricks::default());
    };
    let mut out: Vec<Brick> = Vec::new();
    let mut acc = 0.0;
    for (i, &c) in close.iter().enumerate() {
        acc += volume[i];
        match out.last_mut() {
            #[allow(clippy::float_cmp)] // the first line starts at the first different close
            None if c != first => out.push(Brick::span(i, first, c, std::mem::take(&mut acc))),
            None => {}
            Some(cur) => {
                let up = cur.close > cur.open;
                if (up && c > cur.close) || (!up && c < cur.close) {
                    *cur = Brick {
                        volume: cur.volume + std::mem::take(&mut acc),
                        ..Brick::span(cur.src, cur.open, c, 0.0)
                    };
                } else if (up && cur.close - c >= reversal) || (!up && c - cur.close >= reversal) {
                    let start = cur.close;
                    out.push(Brick::span(i, start, c, std::mem::take(&mut acc)));
                } else {
                    cur.volume += std::mem::take(&mut acc);
                }
            }
        }
    }
    Ok(finish(time, &out))
}

/// Point & Figure, high/low method. Prices snap to the box grid (`floor(high/box)` for
/// X tops, `ceil(low/box)` for O bottoms, with a 1e-9 tolerance). The first column
/// starts at the first close's grid level and needs a one-box move. In a column,
/// extending takes priority over reversing; a reversal needs `reversal` boxes and starts
/// one box beyond the previous column. Columns are bars (X: open = bottom, close = top;
/// O: open = top, close = bottom); the last is still forming.
///
/// # Errors
/// [`ParamError::NonPositive`] box, [`ParamError::ZeroPeriod`] reversal,
/// [`ParamError::LengthMismatch`].
pub fn point_and_figure(
    time: &[i64],
    high: &[f64],
    low: &[f64],
    close: &[f64],
    volume: &[f64],
    box_size: f64,
    reversal: usize,
) -> Result<Bricks, ParamError> {
    check_lengths(
        close.len(),
        &[time.len(), high.len(), low.len(), volume.len()],
    )?;
    check_size(box_size)?;
    check_period(reversal)?;
    let Some(&first) = close.first() else {
        return Ok(Bricks::default());
    };
    let up_level = |h: f64| (h / box_size + 1e-9).floor() * box_size;
    let down_level = |l: f64| (l / box_size - 1e-9).ceil() * box_size;
    #[allow(clippy::cast_precision_loss)]
    let rev = reversal as f64 * box_size;
    let base = up_level(first);
    let mut out: Vec<Brick> = Vec::new();
    let mut acc = 0.0;
    for i in 0..close.len() {
        acc += volume[i];
        let (u, d) = (up_level(high[i]), down_level(low[i]));
        match out.last_mut() {
            None => {
                if u >= base + box_size - 1e-9 {
                    out.push(Brick::span(i, base, u, std::mem::take(&mut acc)));
                } else if d <= base - box_size + 1e-9 {
                    out.push(Brick::span(i, base, d, std::mem::take(&mut acc)));
                }
            }
            Some(col) => {
                let x = col.close > col.open;
                if x && u > col.close + 1e-9 {
                    *col = Brick {
                        volume: col.volume + std::mem::take(&mut acc),
                        ..Brick::span(col.src, col.open, u, 0.0)
                    };
                } else if !x && d < col.close - 1e-9 {
                    *col = Brick {
                        volume: col.volume + std::mem::take(&mut acc),
                        ..Brick::span(col.src, col.open, d, 0.0)
                    };
                } else if x && col.close - d >= rev - 1e-9 {
                    let top = col.close - box_size;
                    out.push(Brick::span(i, top, d, std::mem::take(&mut acc)));
                } else if !x && u - col.close >= rev - 1e-9 {
                    let bottom = col.close + box_size;
                    out.push(Brick::span(i, bottom, u, std::mem::take(&mut acc)));
                } else {
                    col.volume += std::mem::take(&mut acc);
                }
            }
        }
    }
    Ok(finish(time, &out))
}

/// Range bars: each bar spans exactly `range` from low to high before a new one opens at
/// its close. Without ticks, each source bar is walked open → nearer extreme (high on a
/// tie) → other extreme → close. A source bar's volume goes to the bar in progress after
/// it is walked. The last bar is still forming.
///
/// # Errors
/// [`ParamError::NonPositive`] range, [`ParamError::LengthMismatch`].
pub fn range_bars(
    time: &[i64],
    open: &[f64],
    high: &[f64],
    low: &[f64],
    close: &[f64],
    volume: &[f64],
    range: f64,
) -> Result<Bricks, ParamError> {
    check_lengths(
        close.len(),
        &[time.len(), open.len(), high.len(), low.len(), volume.len()],
    )?;
    check_size(range)?;
    let mut out: Vec<Brick> = Vec::new();
    for i in 0..close.len() {
        let (op, hi, lo, cl) = (open[i], high[i], low[i], close[i]);
        let path = if hi - op <= op - lo {
            [op, hi, lo, cl]
        } else {
            [op, lo, hi, cl]
        };
        for p in path {
            let Some(&first) = out.last() else {
                out.push(Brick {
                    src: i,
                    open: p,
                    high: p,
                    low: p,
                    close: p,
                    volume: 0.0,
                });
                continue;
            };
            let mut cur = first;
            loop {
                let edge = if p > cur.low + range + 1e-12 {
                    cur.low + range
                } else if p < cur.high - range - 1e-12 {
                    cur.high - range
                } else {
                    break;
                };
                let n = out.len() - 1;
                out[n] = Brick {
                    high: cur.high.max(edge),
                    low: cur.low.min(edge),
                    close: edge,
                    ..cur
                };
                cur = Brick {
                    src: i,
                    open: edge,
                    high: edge,
                    low: edge,
                    close: edge,
                    volume: 0.0,
                };
                out.push(cur);
            }
            if let Some(last) = out.last_mut() {
                last.high = last.high.max(p);
                last.low = last.low.min(p);
                last.close = p;
            }
        }
        if let Some(last) = out.last_mut() {
            last.volume += volume[i];
        }
    }
    Ok(finish(time, &out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn times(n: usize) -> Vec<i64> {
        (0..i64::try_from(n).unwrap_or(0)).map(|i| i * 60).collect()
    }

    #[test]
    fn renko_needs_two_boxes_to_reverse_and_stacks_bricks() {
        let c = [10.0, 10.5, 12.1, 11.5, 10.9, 9.9];
        let b = renko(&times(6), &c, &[1.0; 6], 1.0).unwrap();
        // 12.1: two up bricks in one bar (times 120, 121); 10.9 doesn't reverse (needs ≤ 10);
        // 9.9 makes one down brick from 11 to 10.
        assert_eq!(b.time, vec![120, 121, 300]);
        assert_eq!(b.open, vec![10.0, 11.0, 11.0]);
        assert_eq!(b.close, vec![11.0, 12.0, 10.0]);
        assert_eq!(b.volume, vec![3.0, 0.0, 3.0]);
    }

    #[test]
    fn line_break_reverses_past_the_last_three_lines() {
        let c = [10.0, 11.0, 12.0, 13.0, 11.5, 9.5];
        let b = line_break(&times(6), &c, &[1.0; 6], 3).unwrap();
        assert_eq!(b.close, vec![11.0, 12.0, 13.0, 9.5]); // 11.5 stays within the last 3 lines
        assert_eq!(b.open.last(), Some(&12.0)); // reversal opens at the last line's open
    }

    #[test]
    fn kagi_extends_and_turns() {
        let c = [10.0, 11.0, 12.0, 11.5, 10.9, 11.4, 12.5];
        let b = kagi(&times(7), &c, &[1.0; 7], 1.0).unwrap();
        assert_eq!(b.open, vec![10.0, 12.0, 10.9]);
        assert_eq!(b.close, vec![12.0, 10.9, 12.5]);
    }

    #[test]
    fn pnf_reverses_three_boxes_one_box_off() {
        let h = [10.2, 11.3, 12.4, 12.1, 11.0, 10.9];
        let l = [9.9, 10.8, 11.9, 11.2, 9.1, 8.7];
        let c = [10.0, 11.0, 12.0, 11.5, 9.5, 9.0];
        let b = point_and_figure(&times(6), &h, &l, &c, &[1.0; 6], 1.0, 3).unwrap();
        assert_eq!(b.open, vec![10.0, 11.0]);
        assert_eq!(b.close, vec![12.0, 9.0]);
    }

    #[test]
    fn range_bars_split_at_exact_ranges() {
        let b = range_bars(&times(1), &[10.0], &[13.2], &[10.0], &[13.0], &[5.0], 1.0).unwrap();
        // path 10 → 10 (low) → 13.2 → 13: bars 10-11, 11-12, 12-13, then forming 13-13.2
        assert_eq!(b.open, vec![10.0, 11.0, 12.0, 13.0]);
        assert_eq!(b.close, vec![11.0, 12.0, 13.0, 13.0]);
        assert_eq!(b.high.last(), Some(&13.2));
        assert_eq!(b.time, vec![0, 1, 2, 3]);
        assert_eq!(b.volume, vec![0.0, 0.0, 0.0, 5.0]);
    }

    #[test]
    fn rejects_bad_sizes() {
        assert_eq!(
            renko(&[0], &[1.0], &[1.0], 0.0),
            Err(ParamError::NonPositive)
        );
        assert_eq!(
            kagi(&[0], &[1.0], &[1.0], f64::NAN),
            Err(ParamError::NonPositive)
        );
        assert_eq!(
            line_break(&[0], &[1.0], &[1.0], 0),
            Err(ParamError::ZeroPeriod)
        );
    }
}
