//! Golden tests against fixtures from `tests/golden/gen.py` (independent Python reference).

use engine_core as ec;

fn csv(text: &str) -> Vec<Vec<f64>> {
    let mut lines = text.lines();
    let cols = lines.next().expect("header").split(',').count();
    let mut out = vec![Vec::new(); cols];
    for line in lines {
        for (i, cell) in line.split(',').enumerate() {
            out[i].push(if cell == "nan" {
                f64::NAN
            } else {
                cell.parse().expect("number")
            });
        }
    }
    out
}

macro_rules! fixture {
    ($name:literal) => {
        csv(include_str!(concat!("golden/", $name, ".csv")))
    };
}

fn assert_close(name: &str, got: &[f64], want: &[f64]) {
    assert_eq!(got.len(), want.len(), "{name}: length");
    for (i, (g, w)) in got.iter().zip(want).enumerate() {
        if w.is_nan() {
            assert!(g.is_nan(), "{name}[{i}]: expected NaN, got {g}");
        } else {
            let tol = 1e-9 * w.abs().max(1.0);
            assert!((g - w).abs() <= tol, "{name}[{i}]: got {g}, want {w}");
        }
    }
}

struct Input {
    time: Vec<i64>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
}

fn input() -> Input {
    let c = fixture!("input");
    Input {
        #[allow(clippy::cast_possible_truncation)]
        time: c[0].iter().map(|&t| t as i64).collect(),
        open: c[1].clone(),
        high: c[2].clone(),
        low: c[3].clone(),
        close: c[4].clone(),
        volume: c[5].clone(),
    }
}

#[test]
fn moving_averages() {
    let x = input();
    assert_close(
        "sma",
        &ec::sma(&x.close, 20).unwrap(),
        &fixture!("sma_20")[0],
    );
    assert_close(
        "ema",
        &ec::ema(&x.close, 20).unwrap(),
        &fixture!("ema_20")[0],
    );
    assert_close(
        "wma",
        &ec::wma(&x.close, 20).unwrap(),
        &fixture!("wma_20")[0],
    );
}

#[test]
fn oscillators() {
    let x = input();
    assert_close(
        "rsi",
        &ec::rsi(&x.close, 14).unwrap(),
        &fixture!("rsi_14")[0],
    );
    let m = ec::macd(&x.close, 12, 26, 9).unwrap();
    let f = fixture!("macd_12_26_9");
    assert_close("macd", &m.macd, &f[0]);
    assert_close("macd.signal", &m.signal, &f[1]);
    assert_close("macd.hist", &m.histogram, &f[2]);
    let s = ec::stochastic(&x.high, &x.low, &x.close, 14, 3, 3).unwrap();
    let f = fixture!("stoch_14_3_3");
    assert_close("stoch.k", &s.k, &f[0]);
    assert_close("stoch.d", &s.d, &f[1]);
}

#[test]
fn volatility() {
    let x = input();
    let b = ec::bollinger(&x.close, 20, 2.0).unwrap();
    let f = fixture!("bbands_20_2");
    assert_close("bb.middle", &b.middle, &f[0]);
    assert_close("bb.upper", &b.upper, &f[1]);
    assert_close("bb.lower", &b.lower, &f[2]);
    assert_close(
        "atr",
        &ec::atr(&x.high, &x.low, &x.close, 14).unwrap(),
        &fixture!("atr_14")[0],
    );
}

#[test]
fn volume_based() {
    let x = input();
    assert_close(
        "obv",
        &ec::obv(&x.close, &x.volume).unwrap(),
        &fixture!("obv")[0],
    );
    let v = ec::vwap(&x.time, &x.high, &x.low, &x.close, &x.volume).unwrap();
    assert_close("vwap", &v, &fixture!("vwap")[0]);
}

#[test]
fn heikin_ashi() {
    let x = input();
    let h = ec::heikin_ashi(&x.open, &x.high, &x.low, &x.close).unwrap();
    let f = fixture!("heikin_ashi");
    assert_close("ha.open", &h.open, &f[0]);
    assert_close("ha.high", &h.high, &f[1]);
    assert_close("ha.low", &h.low, &f[2]);
    assert_close("ha.close", &h.close, &f[3]);
}

#[test]
fn volume_profile() {
    let x = input();
    let p = ec::volume_profile(&x.high, &x.low, &x.volume, 24, 0.7).unwrap();
    let meta = &fixture!("vprofile_24_meta")[0];
    assert_close("vp.rows", &p.rows, &fixture!("vprofile_24")[0]);
    assert_close("vp.low/high", &[p.low, p.high], &meta[0..2]);
    #[allow(clippy::cast_precision_loss)]
    let idx = [
        p.poc as f64,
        p.value_area_low as f64,
        p.value_area_high as f64,
    ];
    assert_close("vp.poc/va", &idx, &meta[2..5]);
}

#[test]
fn rejects_mismatched_lengths() {
    assert_eq!(
        ec::atr(&[1.0], &[1.0, 2.0], &[1.0], 1),
        Err(ec::ParamError::LengthMismatch)
    );
    assert_eq!(
        ec::obv(&[1.0, 2.0], &[1.0]),
        Err(ec::ParamError::LengthMismatch)
    );
}

fn assert_bricks(name: &str, got: &ec::Bricks, want: &[Vec<f64>]) {
    #[allow(clippy::cast_precision_loss)]
    let time: Vec<f64> = got.time.iter().map(|&t| t as f64).collect();
    assert_close(&format!("{name}.time"), &time, &want[0]);
    assert_close(&format!("{name}.open"), &got.open, &want[1]);
    assert_close(&format!("{name}.high"), &got.high, &want[2]);
    assert_close(&format!("{name}.low"), &got.low, &want[3]);
    assert_close(&format!("{name}.close"), &got.close, &want[4]);
    assert_close(&format!("{name}.volume"), &got.volume, &want[5]);
}

#[test]
fn renko() {
    let x = input();
    let b = ec::renko(&x.time, &x.close, &x.volume, 1.0).unwrap();
    assert_bricks("renko", &b, &fixture!("renko_1"));
}

#[test]
fn line_break() {
    let x = input();
    let b = ec::line_break(&x.time, &x.close, &x.volume, 3).unwrap();
    assert_bricks("line_break", &b, &fixture!("line_break_3"));
}

#[test]
fn kagi() {
    let x = input();
    let b = ec::kagi(&x.time, &x.close, &x.volume, 1.0).unwrap();
    assert_bricks("kagi", &b, &fixture!("kagi_1"));
}

#[test]
fn point_and_figure() {
    let x = input();
    let b = ec::point_and_figure(&x.time, &x.high, &x.low, &x.close, &x.volume, 0.5, 3).unwrap();
    assert_bricks("pnf", &b, &fixture!("pnf_05_3"));
}

#[test]
fn range_bars() {
    let x = input();
    let b = ec::range_bars(&x.time, &x.open, &x.high, &x.low, &x.close, &x.volume, 1.5).unwrap();
    assert_bricks("range", &b, &fixture!("range_15"));
}

#[test]
fn sessions() {
    let x = input();
    #[allow(clippy::cast_possible_truncation)]
    let ids: Vec<i64> = fixture!("sessions_ids")[0]
        .iter()
        .map(|&v| v as i64)
        .collect();
    let r = ec::session_ranges(&x.open, &x.high, &x.low, &x.close, &ids).unwrap();
    let f = fixture!("sessions");
    #[allow(clippy::cast_precision_loss)]
    let col = |k: fn(&ec::SessionRange) -> f64| r.iter().map(k).collect::<Vec<f64>>();
    assert_close("sess.start", &col(|s| s.start as f64), &f[0]);
    assert_close("sess.end", &col(|s| s.end as f64), &f[1]);
    assert_close("sess.open", &col(|s| s.open), &f[2]);
    assert_close("sess.high", &col(|s| s.high), &f[3]);
    assert_close("sess.low", &col(|s| s.low), &f[4]);
    assert_close("sess.close", &col(|s| s.close), &f[5]);
    assert_close("sess.average", &col(|s| s.average), &f[6]);
}
