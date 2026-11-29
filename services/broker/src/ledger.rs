//! Position accounting (pure). Positions are signed (long > 0, short < 0) with an average
//! entry price; realized P&L is booked on the part of a fill that reduces the position.

/// Quantities below this are float dust from repeated partial closes.
pub const DUST: f64 = 1e-12;

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Position {
    pub qty: f64,
    pub avg: f64,
}

impl Position {
    pub fn is_flat(self) -> bool {
        self.qty.abs() < DUST
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Applied {
    pub position: Position,
    pub realized: f64,
}

/// Applies a signed fill of `q` at `price`.
pub fn apply(pos: Position, q: f64, price: f64) -> Applied {
    if pos.is_flat() || pos.qty.signum() == q.signum() {
        let qty = pos.qty + q;
        let avg = if pos.is_flat() {
            price
        } else {
            (pos.avg * pos.qty.abs() + price * q.abs()) / qty.abs()
        };
        return Applied {
            position: Position { qty, avg },
            realized: 0.0,
        };
    }
    let closing = q.abs().min(pos.qty.abs());
    let realized = closing * (price - pos.avg) * pos.qty.signum();
    let qty = pos.qty + q;
    // Residue relative to the sizes involved: 1e9 units of a tiny coin leave float dust far
    // above an absolute epsilon, which would otherwise linger as a ghost position.
    let dust = DUST.max(pos.qty.abs().max(q.abs()) * 1e-12);
    let position = if qty.abs() < dust {
        Position::default()
    } else if qty.signum() == pos.qty.signum() {
        Position { qty, avg: pos.avg } // partially reduced: entry price unchanged
    } else {
        Position { qty, avg: price } // flipped: the remainder opened at this price
    };
    Applied { position, realized }
}

/// The part of a reduce-only fill that actually reduces; 0 when there is nothing to reduce.
pub fn reduce_only(pos: Position, q: f64) -> f64 {
    if pos.is_flat() || pos.qty.signum() == q.signum() {
        0.0
    } else {
        q.signum() * q.abs().min(pos.qty.abs())
    }
}

/// Margin in use at 1× leverage, valued at entry.
pub fn notional(p: Position) -> f64 {
    p.qty.abs() * p.avg
}

#[cfg(test)]
mod tests {
    #[test]
    fn closing_a_huge_position_in_parts_leaves_it_flat() {
        let mut p = apply(Position::default(), 1_234_567_890.1, 0.000_012).position;
        for part in [-1_000_000_000.03, -234_567_890.07] {
            p = apply(p, part, 0.000_013).position;
        }
        assert!(p.is_flat(), "{p:?}");
    }

    use super::*;

    fn pos(qty: f64, avg: f64) -> Position {
        Position { qty, avg }
    }

    #[test]
    fn opens_adds_and_averages() {
        let a = apply(Position::default(), 2.0, 100.0);
        assert_eq!(
            a,
            Applied {
                position: pos(2.0, 100.0),
                realized: 0.0
            }
        );
        let b = apply(a.position, 2.0, 110.0);
        assert_eq!(b.position, pos(4.0, 105.0));
    }

    #[test]
    fn reduces_closes_and_flips_longs_and_shorts() {
        let r = apply(pos(4.0, 105.0), -1.0, 115.0);
        assert_eq!(
            r,
            Applied {
                position: pos(3.0, 105.0),
                realized: 10.0
            }
        );
        let c = apply(pos(3.0, 105.0), -3.0, 100.0);
        assert_eq!(
            c,
            Applied {
                position: Position::default(),
                realized: -15.0
            }
        );
        let f = apply(pos(1.0, 100.0), -3.0, 90.0);
        assert_eq!(
            f,
            Applied {
                position: pos(-2.0, 90.0),
                realized: -10.0
            }
        );
        // A short profits when price falls.
        let s = apply(pos(-2.0, 90.0), 2.0, 80.0);
        assert_eq!(
            s,
            Applied {
                position: Position::default(),
                realized: 20.0
            }
        );
    }

    #[test]
    fn reduce_only_clips_to_the_position() {
        assert!((reduce_only(pos(2.0, 1.0), -5.0) + 2.0).abs() < DUST);
        assert!((reduce_only(pos(-2.0, 1.0), 1.0) - 1.0).abs() < DUST);
        assert!(reduce_only(pos(2.0, 1.0), 1.0).abs() < DUST);
        assert!(reduce_only(Position::default(), -1.0).abs() < DUST);
    }
}
