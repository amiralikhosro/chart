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

/// Market session ranges, flattened 7 per session:
/// `[start, end, open, high, low, close, average, ...]`. `ids[i]` is the session occurrence
/// of bar `i` (negative = none), computed by the caller from its time-zone calendar.
#[wasm_bindgen]
pub fn session_ranges(
    open: &[f64],
    high: &[f64],
    low: &[f64],
    close: &[f64],
    ids: &[f64],
) -> Result<Vec<f64>, JsError> {
    #[allow(clippy::cast_possible_truncation)]
    let ids: Vec<i64> = ids
        .iter()
        .map(|&v| if v.is_finite() { v as i64 } else { -1 })
        .collect();
    let r = ec::session_ranges(open, high, low, close, &ids).map_err(|e| js(&e))?;
    #[allow(clippy::cast_precision_loss)]
    Ok(r.iter()
        .flat_map(|s| {
            [
                s.start as f64,
                s.end as f64,
                s.open,
                s.high,
                s.low,
                s.close,
                s.average,
            ]
        })
        .collect())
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

/// Time-independent chart types. `kind`: `renko` (size = box), `line_break` (size =
/// lines), `kagi` (size = reversal), `pnf` (size = box, `reversal` boxes), `range`
/// (size = range). Flattened `[time, open, high, low, close, volume]` × n bricks.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen]
pub fn bricks(
    kind: &str,
    time: &[f64],
    open: &[f64],
    high: &[f64],
    low: &[f64],
    close: &[f64],
    volume: &[f64],
    size: f64,
    reversal: usize,
) -> Result<Vec<f64>, JsError> {
    #[allow(clippy::cast_possible_truncation)]
    let t: Vec<i64> = time.iter().map(|&s| s as i64).collect();
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let lines = size.max(0.0).round() as usize;
    let b = match kind {
        "renko" => ec::renko(&t, close, volume, size),
        "line_break" => ec::line_break(&t, close, volume, lines),
        "kagi" => ec::kagi(&t, close, volume, size),
        "pnf" => ec::point_and_figure(&t, high, low, close, volume, size, reversal),
        "range" => ec::range_bars(&t, open, high, low, close, volume, size),
        other => return Err(JsError::new(&format!("unknown chart type {other}"))),
    }
    .map_err(|e| js(&e))?;
    #[allow(clippy::cast_precision_loss)]
    let times: Vec<f64> = b.time.iter().map(|&t| t as f64).collect();
    Ok(flat(&[
        &times, &b.open, &b.high, &b.low, &b.close, &b.volume,
    ]))
}

// ---------------------------------------------------------------- ChartScript

#[derive(serde::Serialize)]
struct CheckResult<'a> {
    ok: bool,
    diagnostics: Vec<lang::Diagnostic>,
    meta: Option<&'a lang::Meta>,
}

/// Editor linting: never throws. JSON `{ ok, diagnostics: [{severity, message, line, col,
/// endLine, endCol}], meta }`.
#[wasm_bindgen]
pub fn check_script(source: &str) -> String {
    let json = match lang::check(source) {
        Ok(c) => serde_json::to_string(&CheckResult {
            ok: true,
            diagnostics: c.warnings.clone(),
            meta: Some(&c.meta),
        }),
        Err(errors) => serde_json::to_string(&CheckResult {
            ok: false,
            diagnostics: errors,
            meta: None,
        }),
    };
    json.unwrap_or_default()
}

/// Functions and values for completion/hover: JSON `{ funcs: [...], values: [...] }`.
#[wasm_bindgen]
pub fn script_builtins() -> String {
    #[derive(serde::Serialize)]
    struct Value {
        name: &'static str,
        ty: lang::builtins::Ty,
        doc: &'static str,
    }
    let values: Vec<Value> = lang::builtins::VALUES
        .iter()
        .map(|(name, ty, doc)| Value { name, ty: *ty, doc })
        .collect();
    serde_json::json!({ "funcs": lang::builtins::FUNCS, "values": values }).to_string()
}

/// A compiled script; run it as many times as needed (new bars, new inputs).
#[wasm_bindgen]
pub struct Script {
    compiled: lang::Compiled,
}

#[wasm_bindgen]
impl Script {
    /// Throws with the JSON diagnostics array when the script doesn't compile.
    #[wasm_bindgen(constructor)]
    pub fn new(source: &str) -> Result<Script, JsError> {
        lang::check(source)
            .map(|compiled| Script { compiled })
            .map_err(|e| JsError::new(&serde_json::to_string(&e).unwrap_or_default()))
    }

    /// JSON `Meta`: kind, name, overlay, inputs, plots, hlines, strategy settings.
    pub fn meta(&self) -> String {
        serde_json::to_string(&self.compiled.meta).unwrap_or_default()
    }

    #[allow(clippy::too_many_arguments)]
    pub fn run(
        &self,
        inputs: &[f64],
        time: &[f64],
        open: &[f64],
        high: &[f64],
        low: &[f64],
        close: &[f64],
        volume: &[f64],
    ) -> Result<ScriptRun, JsError> {
        let n = close.len();
        if [time.len(), open.len(), high.len(), low.len(), volume.len()]
            .iter()
            .any(|&l| l != n)
        {
            return Err(JsError::new("bar columns must have equal lengths"));
        }
        let bars = lang::Bars {
            time,
            open,
            high,
            low,
            close,
            volume,
        };
        Ok(ScriptRun {
            out: lang::run(&self.compiled, inputs, bars),
        })
    }
}

#[wasm_bindgen]
pub struct ScriptRun {
    out: lang::Output,
}

#[wasm_bindgen]
impl ScriptRun {
    pub fn plot_count(&self) -> usize {
        self.out.plots.len()
    }
    pub fn plot_values(&self, i: usize) -> Vec<f64> {
        self.out
            .plots
            .get(i)
            .map_or_else(Vec::new, |p| p.values.clone())
    }
    /// Per-bar packed RGBA (NaN = default); empty when the plot's color is constant.
    pub fn plot_colors(&self, i: usize) -> Vec<f64> {
        self.out
            .plots
            .get(i)
            .and_then(|p| p.colors.clone())
            .unwrap_or_default()
    }
    /// JSON hlines with prices resolved from the inputs.
    pub fn hlines(&self) -> String {
        serde_json::to_string(&self.out.hlines).unwrap_or_default()
    }
    /// JSON `{ trades, metrics }`, or an empty string for indicators.
    pub fn backtest(&self) -> String {
        self.out.backtest.as_ref().map_or_else(String::new, |b| {
            serde_json::to_string(b).unwrap_or_default()
        })
    }
    /// JSON `{ lines, labels, boxes }`: x in bar indices, colors packed RGBA (null = default).
    pub fn drawings(&self) -> String {
        serde_json::to_string(&self.out.drawings).unwrap_or_default()
    }
    /// JSON: per `alert(…)` condition, the bar indices where it was true.
    pub fn alerts(&self) -> String {
        serde_json::to_string(&self.out.alerts).unwrap_or_default()
    }
    pub fn equity(&self) -> Vec<f64> {
        self.out
            .backtest
            .as_ref()
            .map_or_else(Vec::new, |b| b.equity.clone())
    }
}
