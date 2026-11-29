use crate::{ParamError, check_lengths, check_period};

/// Volume by price over a set of bars.
#[derive(Debug, Clone, PartialEq)]
pub struct VolumeProfile {
    /// Price range covered: rows split `[low, high]` evenly.
    pub low: f64,
    pub high: f64,
    /// Volume per row, lowest price first.
    pub rows: Vec<f64>,
    /// Point of control: the row with the most volume (lowest index on ties).
    pub poc: usize,
    /// Value area: inclusive row range holding at least `value_area` of the volume.
    pub value_area_low: usize,
    pub value_area_high: usize,
}

/// Volume profile with `rows` equal price rows. Each bar's volume is spread over its
/// `[low, high]` in proportion to the overlap with each row (no intrabar data needed); a
/// bar with `high == low` puts all of it in the row containing that price. The value area
/// grows from the POC toward the larger neighbouring row (above on ties) until it holds
/// `value_area` (e.g. 0.7) of the total.
///
/// # Errors
/// [`ParamError::ZeroPeriod`] if `rows == 0`, [`ParamError::LengthMismatch`].
pub fn volume_profile(
    high: &[f64],
    low: &[f64],
    volume: &[f64],
    rows: usize,
    value_area: f64,
) -> Result<VolumeProfile, ParamError> {
    check_period(rows)?;
    check_lengths(volume.len(), &[high.len(), low.len()])?;
    let lo = low.iter().copied().fold(f64::INFINITY, f64::min);
    let hi = high.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let mut out = vec![0.0; rows];
    if volume.is_empty() || hi <= lo {
        out[0] = volume.iter().sum();
        let (low, high) = if volume.is_empty() {
            (0.0, 0.0)
        } else {
            (lo, hi)
        };
        return Ok(VolumeProfile {
            low,
            high,
            rows: out,
            poc: 0,
            value_area_low: 0,
            value_area_high: 0,
        });
    }
    let step = (hi - lo) / rows as f64;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let row_of = |price: f64| (((price - lo) / step) as usize).min(rows - 1);
    for ((&bh, &bl), &bv) in high.iter().zip(low).zip(volume) {
        if bh <= bl {
            out[row_of(bh)] += bv;
            continue;
        }
        for (r, slot) in out
            .iter_mut()
            .enumerate()
            .take(row_of(bh) + 1)
            .skip(row_of(bl))
        {
            let r_lo = lo + r as f64 * step;
            let r_hi = lo + (r + 1) as f64 * step;
            let overlap = bh.min(r_hi) - bl.max(r_lo);
            if overlap > 0.0 {
                *slot += bv * overlap / (bh - bl);
            }
        }
    }
    let mut poc = 0;
    for (r, &v) in out.iter().enumerate() {
        if v > out[poc] {
            poc = r;
        }
    }
    let total: f64 = out.iter().sum();
    let (mut a, mut b, mut acc) = (poc, poc, out[poc]);
    while acc < value_area * total && (a > 0 || b < rows - 1) {
        let up = if b < rows - 1 { out[b + 1] } else { -1.0 };
        let down = if a > 0 { out[a - 1] } else { -1.0 };
        if up >= down {
            b += 1;
            acc += out[b];
        } else {
            a -= 1;
            acc += out[a];
        }
    }
    Ok(VolumeProfile {
        low: lo,
        high: hi,
        rows: out,
        poc,
        value_area_low: a,
        value_area_high: b,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flat_bars_land_in_one_row_without_dividing_by_zero() {
        let p = volume_profile(&[10.0, 12.0], &[10.0, 12.0], &[5.0, 7.0], 4, 0.7).unwrap();
        assert!((p.rows.iter().sum::<f64>() - 12.0).abs() < 1e-12);
        assert_eq!(p.rows[0], 5.0);
        assert_eq!(p.rows[3], 7.0); // the top edge belongs to the top row
        assert_eq!(p.poc, 3);
    }

    #[test]
    fn volume_is_conserved_and_spread_by_overlap() {
        let p = volume_profile(&[4.0], &[0.0], &[8.0], 4, 0.7).unwrap();
        assert_eq!(p.rows, vec![2.0, 2.0, 2.0, 2.0]);
    }

    #[test]
    fn empty_input() {
        let p = volume_profile(&[], &[], &[], 3, 0.7).unwrap();
        assert_eq!(p.rows, vec![0.0; 3]);
    }
}
