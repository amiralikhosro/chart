//! Browser bindings. Inputs cross as `Float64Array` (one copy in); multi-line outputs come
//! back as ONE flat `Float64Array` of `lines × n` (line-major), which JS slices with
//! `subarray` — one copy out instead of one per line. Warm-up positions are `NaN`.
//!
//! Every binding throws a JS `Error` on a zero period or mismatched input lengths.
#![allow(clippy::missing_errors_doc)] // documented once above for all bindings

use engine_core as ec;
use wasm_bindgen::prelude::*;

fn js(err: &ec::ParamError) -> JsError {
    JsError::new(&err.to_string())
}

fn flat(lines: &[&[f64]]) -> Vec<f64> {
    lines.concat()
}

#[wasm_bindgen]
pub fn sma(values: &[f64], period: usize) -> Result<Vec<f64>, JsError> {
    ec::sma(values, period).map_err(|e| js(&e))
}

#[wasm_bindgen]
pub fn ema(values: &[f64], period: usize) -> Result<Vec<f64>, JsError> {
    ec::ema(values, period).map_err(|e| js(&e))
}

#[wasm_bindgen]
pub fn wma(values: &[f64], period: usize) -> Result<Vec<f64>, JsError> {
    ec::wma(values, period).map_err(|e| js(&e))
}

#[wasm_bindgen]
pub fn rsi(values: &[f64], period: usize) -> Result<Vec<f64>, JsError> {
    ec::rsi(values, period).map_err(|e| js(&e))
}

/// `[macd, signal, histogram]`, flattened.
#[wasm_bindgen]
pub fn macd(values: &[f64], fast: usize, slow: usize, signal: usize) -> Result<Vec<f64>, JsError> {
    let m = ec::macd(values, fast, slow, signal).map_err(|e| js(&e))?;
    Ok(flat(&[&m.macd, &m.signal, &m.histogram]))
}

/// `[middle, upper, lower]`, flattened.
#[wasm_bindgen]
pub fn bollinger(values: &[f64], period: usize, k: f64) -> Result<Vec<f64>, JsError> {
    let b = ec::bollinger(values, period, k).map_err(|e| js(&e))?;
    Ok(flat(&[&b.middle, &b.upper, &b.lower]))
}

#[wasm_bindgen]
pub fn atr(high: &[f64], low: &[f64], close: &[f64], period: usize) -> Result<Vec<f64>, JsError> {
    ec::atr(high, low, close, period).map_err(|e| js(&e))
}

/// `[k, d]`, flattened.
#[wasm_bindgen]
pub fn stochastic(
    high: &[f64],
    low: &[f64],
    close: &[f64],
    k_period: usize,
    k_smooth: usize,
    d_period: usize,
) -> Result<Vec<f64>, JsError> {
    let s = ec::stochastic(high, low, close, k_period, k_smooth, d_period).map_err(|e| js(&e))?;
    Ok(flat(&[&s.k, &s.d]))
}

#[wasm_bindgen]
pub fn obv(close: &[f64], volume: &[f64]) -> Result<Vec<f64>, JsError> {
    ec::obv(close, volume).map_err(|e| js(&e))
}

/// `time` is UNIX seconds as `Float64Array` (JS numbers); sessions reset at UTC midnight.
#[wasm_bindgen]
pub fn vwap(
    time: &[f64],
    high: &[f64],
    low: &[f64],
    close: &[f64],
    volume: &[f64],
) -> Result<Vec<f64>, JsError> {
    #[allow(clippy::cast_possible_truncation)]
    let t: Vec<i64> = time.iter().map(|&s| s as i64).collect();
    ec::vwap(&t, high, low, close, volume).map_err(|e| js(&e))
}

/// `[open, high, low, close]`, flattened.
#[wasm_bindgen]
pub fn heikin_ashi(
    open: &[f64],
    high: &[f64],
    low: &[f64],
    close: &[f64],
) -> Result<Vec<f64>, JsError> {
    let h = ec::heikin_ashi(open, high, low, close).map_err(|e| js(&e))?;
    Ok(flat(&[&h.open, &h.high, &h.low, &h.close]))
}

/// Volume profile, flattened: `[low, high, poc, valueAreaLow, valueAreaHigh, ...rows]`.
#[wasm_bindgen]
pub fn volume_profile(
    high: &[f64],
    low: &[f64],
    volume: &[f64],
    rows: usize,
    value_area: f64,
) -> Result<Vec<f64>, JsError> {
    let p = ec::volume_profile(high, low, volume, rows, value_area).map_err(|e| js(&e))?;
    #[allow(clippy::cast_precision_loss)]
    let head = [
        p.low,
        p.high,
        p.poc as f64,
        p.value_area_low as f64,
        p.value_area_high as f64,
    ];
    Ok(flat(&[&head, &p.rows]))
}
