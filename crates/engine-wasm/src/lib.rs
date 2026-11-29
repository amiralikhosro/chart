//! Browser bindings. Slices cross the boundary as `Float64Array` (one copy each way);
//! warm-up positions are `NaN`.

use wasm_bindgen::prelude::*;

fn to_js(err: &engine_core::ParamError) -> JsError {
    JsError::new(&err.to_string())
}

/// Simple moving average.
///
/// # Errors
/// Throws if `period` is zero.
#[wasm_bindgen]
pub fn sma(values: &[f64], period: usize) -> Result<Vec<f64>, JsError> {
    engine_core::sma(values, period).map_err(|e| to_js(&e))
}

/// Exponential moving average.
///
/// # Errors
/// Throws if `period` is zero.
#[wasm_bindgen]
pub fn ema(values: &[f64], period: usize) -> Result<Vec<f64>, JsError> {
    engine_core::ema(values, period).map_err(|e| to_js(&e))
}
