#![allow(
    clippy::float_cmp,
    clippy::needless_range_loop,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss
)] // exact expected values and bar-index casts in tests

//! End-to-end: source → check → run, cross-checked against engine-core's golden fixtures.

use lang::{Bars, Severity, check, run};

fn csv(text: &str) -> Vec<Vec<f64>> {
    let mut lines = text.lines();
    let cols = lines.next().unwrap().split(',').count();
    let mut out = vec![Vec::new(); cols];
    for line in lines {
        for (i, cell) in line.split(',').enumerate() {
            out[i].push(if cell == "nan" {
                f64::NAN
            } else {
                cell.parse().unwrap()
            });
        }
    }
    out
}

macro_rules! golden {
    ($name:literal) => {
        csv(include_str!(concat!(
            "../../engine-core/tests/golden/",
            $name,
            ".csv"
        )))
    };
}

fn input() -> Vec<Vec<f64>> {
    golden!("input")
}

fn bars(c: &[Vec<f64>]) -> Bars<'_> {
    Bars {
        time: &c[0],
        open: &c[1],
        high: &c[2],
        low: &c[3],
        close: &c[4],
        volume: &c[5],
    }
}

fn plots(src: &str) -> Vec<Vec<f64>> {
    let c = check(src).unwrap_or_else(|e| panic!("{src}\n{e:?}"));
    let data = input();
    run(&c, &[], bars(&data))
        .plots
        .into_iter()
        .map(|p| p.values)
        .collect()
}

fn assert_close(name: &str, got: &[f64], want: &[f64]) {
    assert_eq!(got.len(), want.len(), "{name}: length");
    for (i, (g, w)) in got.iter().zip(want).enumerate() {
        if w.is_nan() {
            assert!(g.is_nan(), "{name}[{i}]: expected na, got {g}");
        } else {
            assert!(
                (g - w).abs() <= 1e-9 * w.abs().max(1.0),
                "{name}[{i}]: got {g}, want {w}"
            );
        }
    }
}

#[test]
fn builtin_ta_matches_the_engine() {
    let p = plots(
        "indicator \"ta\"\nplot(ta.sma(close, 20))\nplot(ta.ema(close, 20))\nplot(ta.wma(close, 20))\nplot(ta.rsi(close, 14))\nplot(ta.atr(14))",
    );
    assert_close("sma", &p[0], &golden!("sma_20")[0]);
    assert_close("ema", &p[1], &golden!("ema_20")[0]);
    assert_close("wma", &p[2], &golden!("wma_20")[0]);
    assert_close("rsi", &p[3], &golden!("rsi_14")[0]);
    assert_close("atr", &p[4], &golden!("atr_14")[0]);
}

#[test]
fn indicators_written_in_the_language_match_the_engine() {
    // Bollinger Bands from primitives.
    let p = plots(
        "indicator \"bb\" (overlay: true)\nlet len = input.int(\"Length\", 20)\nlet mult = input.float(\"Mult\", 2)\nlet basis = ta.sma(close, len)\nlet dev = mult * ta.stdev(close, len)\nplot(basis)\nplot(basis + dev)\nplot(basis - dev)",
    );
    let bb = golden!("bbands_20_2");
    assert_close("bb.mid", &p[0], &bb[0]);
    assert_close("bb.up", &p[1], &bb[1]);
    assert_close("bb.lo", &p[2], &bb[2]);
    // MACD from EMAs (same seeding as engine-core).
    let p = plots(
        "indicator \"macd\"\nlet m = ta.ema(close, 12) - ta.ema(close, 26)\nlet s = ta.ema(m, 9)\nplot(m)\nplot(s)\nplot(m - s, style: \"histogram\")",
    );
    let macd = golden!("macd_12_26_9");
    assert_close("macd", &p[0], &macd[0]);
    assert_close("macd.signal", &p[1], &macd[1]);
    assert_close("macd.hist", &p[2], &macd[2]);
    // OBV with var + history.
    let p = plots(
        "indicator \"obv\"\nvar obv = 0\nif bar_index == 0 { obv := volume } else if close > close[1] { obv := obv + volume } else if close < close[1] { obv := obv - volume }\nplot(obv)",
    );
    assert_close("obv", &p[0], &golden!("obv")[0]);
}

#[test]
fn var_let_and_history_semantics() {
    let data = vec![
        vec![0.0, 60.0, 120.0, 180.0],
        vec![1.0; 4],
        vec![1.0; 4],
        vec![1.0; 4],
        vec![10.0, 11.0, 9.0, 12.0],
        vec![1.0; 4],
    ];
    let c = check(
        "var count = 0\ncount := count + 1\nlet up = close > close[1]\nlet onlyUp = 0\nif up { plot(1) }\nplot(count)\nplot(close[1])\nplot(up ? 1 : 0)",
    );
    // plot inside `if` is rejected...
    let errs = c.unwrap_err();
    assert!(errs[0].message.contains("top level"));
    // ...so use a ternary.
    let c = check("var count = 0\ncount := count + 1\nlet up = close > close[1]\nplot(count)\nplot(close[1])\nplot(up ? 1 : na)").unwrap();
    let out = run(&c, &[], bars(&data));
    assert_eq!(out.plots[0].values, vec![1.0, 2.0, 3.0, 4.0]);
    assert!(out.plots[1].values[0].is_nan());
    assert_eq!(&out.plots[1].values[1..], &[10.0, 11.0, 9.0]);
    let up = &out.plots[2].values;
    assert!(up[0].is_nan() && up[1] == 1.0 && up[2].is_nan() && up[3] == 1.0);
}

#[test]
fn per_bar_colors_and_inputs() {
    let c = check("let len = input.int(\"Len\", 3, min: 2, max: 5)\nplot(ta.sma(close, len), color: close > open ? #00ff00 : #ff0000)").unwrap();
    assert_eq!(c.meta.inputs[0].default, 3.0);
    let data = input();
    let out = run(&c, &[99.0], bars(&data)); // clamped to 5
    assert!(out.plots[0].values[3].is_nan() && !out.plots[0].values[4].is_nan());
    let colors = out.plots[0].colors.as_ref().unwrap();
    let expect = |i: usize| {
        if data[4][i] > data[1][i] {
            f64::from(0x00ff_00ffu32)
        } else {
            f64::from(0xff00_00ffu32)
        }
    };
    for i in 0..10 {
        assert_eq!(colors[i], expect(i));
    }
}

#[test]
fn errors_point_at_the_problem() {
    let e = check("let x = close\nlet y = x + true").unwrap_err();
    assert_eq!(e[0].span.line, 2);
    assert!(e[0].message.contains("arithmetic needs numbers"));
    let e = check("let len = close\nplot(ta.sma(close, len))").unwrap_err();
    assert!(e[0].message.contains("length must be fixed"));
    let e = check("plot(ta.smaa(close, 3))").unwrap_err();
    assert!(e[0].message.contains("unknown function `ta.smaa`"));
    let e = check("let a = 1\na := 2").unwrap_err();
    assert!(e[0].message.contains("not a `var`"));
    let e = check("strategy.entry(\"L\", strategy.long)").unwrap_err();
    assert!(e[0].message.contains("strategy"));
    let e = check("let x = close[-1]\nplot(x)").unwrap_err();
    assert!(e[0].message.contains("future"));
    // Collects several errors at once.
    assert_eq!(check("plot(foo)\nplot(bar)").unwrap_err().len(), 2);
}

#[test]
fn warns_about_conditional_ta() {
    let c = check("plot(close > open ? ta.sma(close, 3) : 0)").unwrap();
    assert!(
        c.warnings
            .iter()
            .any(|w| w.severity == Severity::Warning && w.message.contains("inside a condition"))
    );
}

#[test]
fn backtest_fills_next_open_and_reverses() {
    // Bars: open/close chosen so P&L is easy to check by hand.
    let data = vec![
        vec![0.0, 1.0, 2.0, 3.0, 4.0],
        vec![100.0, 100.0, 110.0, 120.0, 90.0], // open
        vec![200.0; 5],
        vec![50.0; 5],
        vec![100.0, 105.0, 115.0, 100.0, 95.0], // close
        vec![1.0; 5],
    ];
    let c = check(
        "strategy \"flip\" (initial_capital: 1000, qty_percent: 100)\nif bar_index == 0 { strategy.entry(\"L\", strategy.long) }\nif bar_index == 2 { strategy.entry(\"S\", strategy.short) }\nif bar_index == 3 { strategy.close_all() }",
    )
    .unwrap();
    let bt = run(&c, &[], bars(&data)).backtest.unwrap();
    // Long 10 units @100 (bar 1 open) → reversed @120 (bar 3 open): +200.
    // Short 1200/120 = 10 units @120 → closed @90 (bar 4 open): +300.
    assert_eq!(bt.trades.len(), 2);
    assert_eq!(
        (bt.trades[0].entry_price, bt.trades[0].exit_price),
        (100.0, Some(120.0))
    );
    assert!((bt.trades[0].pnl - 200.0).abs() < 1e-9);
    assert_eq!(bt.trades[1].direction, "short");
    assert!((bt.trades[1].pnl - 300.0).abs() < 1e-9);
    assert!((bt.metrics.net_profit - 500.0).abs() < 1e-9);
    assert_eq!(bt.metrics.win_rate, Some(100.0));
    assert_eq!(bt.metrics.profit_factor, None); // no losing trades
    assert_eq!(bt.equity.len(), 5);
    // Equity marks the open long at bar 2's close: 1000 + 10 * (115 - 100).
    assert!((bt.equity[2] - 1150.0).abs() < 1e-9);
}

#[test]
fn backtest_commission_and_open_position() {
    let data = vec![
        vec![0.0, 1.0, 2.0],
        vec![100.0, 100.0, 100.0],
        vec![100.0; 3],
        vec![100.0; 3],
        vec![100.0, 100.0, 110.0],
        vec![1.0; 3],
    ];
    let c = check("strategy \"c\" (initial_capital: 1010, commission_percent: 1)\nif bar_index == 0 { strategy.entry(\"L\", strategy.long) }").unwrap();
    let bt = run(&c, &[], bars(&data)).backtest.unwrap();
    // Sized so position + 1% fee fit: 10 units, fee 10. Open at the end: unrealized +100 - fee.
    assert_eq!(bt.trades.len(), 1);
    assert!(bt.trades[0].exit_time.is_none());
    assert!((bt.trades[0].qty - 10.0).abs() < 1e-9);
    assert!((bt.trades[0].pnl - 90.0).abs() < 1e-9);
    assert_eq!(bt.metrics.closed_trades, 0);
}

#[test]
fn alert_conditions_record_the_bars_where_they_hold() {
    let src = r#"
indicator "Alerts"
let r = ta.rsi(close, 14)
plot(r)
alert(ta.crossover(r, 50), "RSI crossed above 50")
alert(close > open, "Up bar")
"#;
    let c = check(src).unwrap();
    assert_eq!(c.meta.alerts.len(), 2);
    assert_eq!(c.meta.alerts[0].message, "RSI crossed above 50");
    let data = input();
    let out = run(&c, &[], bars(&data));
    let ups: Vec<usize> = (0..data[4].len())
        .filter(|&i| data[4][i] > data[1][i])
        .collect();
    assert_eq!(out.alerts[1], ups);
    assert_ne!(out.alerts[0].len(), 0);
    assert!(out.alerts[0].iter().all(|&i| i >= 14));
}

#[test]
fn alert_needs_a_condition_and_a_literal_message() {
    let errs = check("indicator \"x\"\nlet m = \"hi\"\nalert(close, \"x\")").unwrap_err();
    assert!(errs.iter().any(|e| e.severity == Severity::Error));
    let errs = check("indicator \"x\"\nalert(close > 1, close)").unwrap_err();
    assert!(errs.iter().any(|e| e.message.contains("text")));
}

/// Brute-force pivot reference: the value at `i - right` when strictly beyond the `left`
/// bars before it and at least as far as the `right` bars after it.
fn pivot_ref(src: &[f64], left: usize, right: usize, high: bool) -> Vec<f64> {
    (0..src.len())
        .map(|i| {
            if i < left + right {
                return f64::NAN;
            }
            let c = i - right;
            let v = src[c];
            let before = (c - left..c).all(|j| if high { v > src[j] } else { v < src[j] });
            let after = (c + 1..=i).all(|j| if high { v >= src[j] } else { v <= src[j] });
            if before && after { v } else { f64::NAN }
        })
        .collect()
}

#[test]
fn pivots_and_extreme_bars_match_a_brute_force_reference() {
    let data = input();
    let p = plots(
        "indicator \"p\"\nplot(ta.pivothigh(high, 5, 3))\nplot(ta.pivotlow(low, 2, 4))\nplot(ta.highestbars(high, 10))\nplot(ta.lowestbars(low, 10))",
    );
    assert_close("pivothigh", &p[0], &pivot_ref(&data[2], 5, 3, true));
    assert_close("pivotlow", &p[1], &pivot_ref(&data[3], 2, 4, false));
    assert!(
        p[0].iter().filter(|v| !v.is_nan()).count() > 5,
        "some pivots found"
    );
    for i in 9..data[2].len() {
        let window = &data[2][i - 9..=i];
        let max = window.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let ago = p[2][i] as usize;
        assert_eq!(data[2][i - ago], max, "highestbars[{i}]");
        // The most recent bar among equal highs.
        assert!(
            window[10 - ago..].iter().all(|&v| v < max),
            "most recent tie at {i}"
        );
        let lo = data[3][i - 9..=i]
            .iter()
            .copied()
            .fold(f64::INFINITY, f64::min);
        assert_eq!(data[3][i - p[3][i] as usize], lo, "lowestbars[{i}]");
    }
    assert!(p[2][8].is_nan());
}

#[test]
fn drawings_record_lines_labels_and_boxes_with_bar_coordinates() {
    let src = r#"
indicator "zigzag" (overlay: true)
let ph = ta.pivothigh(high, 3, 3)
let hi = ta.highest(high, 10)
let lo = ta.lowest(low, 10)
var lastx = na
var lasty = na
if not is_na(ph) {
  if not is_na(lastx) {
    line(lastx, lasty, bar_index - 3, ph, color: color.orange, width: 2, style: "dashed")
  }
  lastx := bar_index - 3
  lasty := ph
  label(bar_index - 3, ph, "H {}")
}
if bar_index == last_bar_index {
  box(bar_index - 10, hi, bar_index + 5, lo, color: color.rgb(0, 0, 255, 0.2))
  line(bar_index, close, bar_index + 1, close, extend: "right")
}
"#;
    let c = check(src).unwrap_or_else(|e| panic!("{e:?}"));
    assert!(c.warnings.is_empty(), "{:?}", c.warnings);
    let data = input();
    let out = run(&c, &[], bars(&data));
    let d = &out.drawings;
    let pivots = pivot_ref(&data[2], 3, 3, true);
    let found: Vec<usize> = (0..pivots.len()).filter(|&i| !pivots[i].is_nan()).collect();
    assert_eq!(d.labels.len(), found.len());
    assert_eq!(
        d.lines.len(),
        found.len() - 1 + 1,
        "a zigzag leg per pivot after the first, plus the last-bar line"
    );
    let first = &d.lines[0];
    assert_eq!(first.x1, (found[0] - 3) as f64);
    assert_eq!(first.y2, pivots[found[1]]);
    assert_eq!(first.width, 2.0);
    assert_eq!(first.style, lang::compile::LineStyle::Dashed);
    assert!(!first.color.is_nan());
    assert_eq!(d.labels[0].text, "H {}");
    let last = d.lines.back().unwrap();
    let n = data[4].len();
    assert_eq!(last.x2, n as f64, "x may lie beyond the last bar");
    assert_eq!(last.extend, lang::compile::Extend::Right);
    assert_eq!(d.boxes.len(), 1);
    assert_eq!(d.boxes[0].x1, (n - 11) as f64);
}

#[test]
fn drawings_keep_the_newest_and_skip_na_points() {
    let src =
        "indicator \"many\"\nlabel(bar_index, close, \"x\")\nline(bar_index, na, bar_index, close)";
    let c = check(src).unwrap();
    let n = 1200;
    let col: Vec<f64> = (0..n).map(f64::from).collect();
    let b = Bars {
        time: &col,
        open: &col,
        high: &col,
        low: &col,
        close: &col,
        volume: &col,
    };
    let d = run(&c, &[], b).drawings;
    assert_eq!(d.labels.len(), lang::MAX_DRAWINGS);
    assert_eq!(d.labels[0].x, f64::from(n - 500));
    assert!(d.lines.is_empty());
}

#[test]
fn drawing_arguments_are_checked() {
    let bad = |src: &str, needle: &str| {
        let e = check(src).expect_err(src);
        assert!(e.iter().any(|d| d.message.contains(needle)), "{src}: {e:?}");
    };
    bad(
        "indicator \"x\"\nline(0, 1, 2, 3, style: \"wavy\")",
        "style is",
    );
    bad(
        "indicator \"x\"\nline(0, 1, 2, 3, extend: \"left\")",
        "extend is",
    );
    bad("indicator \"x\"\nlabel(0, 1, 2)", "text literal");
    bad(
        "indicator \"x\"\nbox(0, 1, 2, true)",
        "coordinates are numbers",
    );
    bad("indicator \"x\"\nlet y = line(0, 1, 2, 3)", "statement");
}

#[test]
fn deeply_nested_scripts_are_refused_not_crashed() {
    // Each of these would overflow the stack in the checker/compiler/VM if accepted.
    let deep = |open: &str, close: &str, n: usize| {
        format!(
            "indicator \"d\"\nplot({}close{})",
            open.repeat(n),
            close.repeat(n)
        )
    };
    for src in [
        deep("(", ")", 5_000),
        deep("-", "", 20_000),
        format!("indicator \"d\"\nplot(close{})", " + close".repeat(5_000)),
        format!(
            "indicator \"d\"\nplot(close)\nif close > 0 {{\n  plot(close)\n}}{}",
            " else if close > 1 {\n  hline(1)\n}".repeat(1_000)
        ),
    ] {
        let e = check(&src).expect_err("too deep");
        assert!(e[0].message.contains("nested too deeply"), "{:?}", e[0]);
    }
    // Ordinary long expressions still compile.
    let fine = format!("indicator \"d\"\nplot(close{})", " + close".repeat(150));
    assert!(check(&fine).is_ok());
}

#[test]
fn scripts_are_bounded_in_ta_calls() {
    let many = format!(
        "indicator \"t\"\nplot(0{})",
        " + ta.sma(close, 3)".repeat(129)
    );
    let e = check(&many).expect_err("too many");
    assert!(e.iter().any(|d| d.message.contains("ta.* calls")), "{e:?}");
    let ok = format!(
        "indicator \"t\"\nplot(0{})",
        " + ta.sma(close, 3)".repeat(128)
    );
    assert!(check(&ok).is_ok());
}

#[test]
fn per_bar_output_is_capped() {
    for (src, what) in [
        (
            format!("indicator \"x\"\n{}", "plot(1)\n".repeat(65)),
            "plots",
        ),
        (
            format!(
                "indicator \"x\"\nplot(1)\n{}",
                (0..501)
                    .map(|i| format!("let v{i} = close + {i}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            ),
            "variables",
        ),
        (
            format!(
                "strategy \"x\"\n{}",
                "strategy.entry(\"a\", strategy.long)\nstrategy.close(\"a\")\n".repeat(33)
            ),
            "strategy orders",
        ),
    ] {
        let e = check(&src).unwrap_err();
        assert!(e.iter().any(|d| d.message.contains(what)), "{what}: {e:?}");
    }
    let long = format!("strategy \"x\"\nstrategy.entry(\"{}\", 1)", "a".repeat(65));
    assert!(check(&long).is_err());
}

#[test]
fn an_infinite_value_does_not_poison_averages() {
    let mut data = input();
    data[5][100] = 0.0; // log(0) = -inf
    let c = check("indicator \"x\"\nplot(ta.sma(math.log(volume), 20))").unwrap();
    let out = run(&c, &[], bars(&data));
    assert!(out.plots[0].values[130].is_finite());
}

#[test]
fn a_short_that_lost_everything_stays_closed() {
    let close = [100.0, 100.0, 200.0, 350.0, 50.0, 50.0];
    let time = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0];
    let c = check("strategy \"x\" (initial_capital: 1000)\nif bar_index == 0 { strategy.entry(\"s\", strategy.short) }").unwrap();
    let bars = Bars {
        time: &time,
        open: &close,
        high: &close,
        low: &close,
        close: &close,
        volume: &close,
    };
    let b = run(&c, &[], bars).backtest.unwrap();
    assert!(b.metrics.net_profit <= -1000.0, "{}", b.metrics.net_profit);
    assert_eq!(b.metrics.closed_trades, 1);
}

#[test]
fn warmup_grows_with_recursive_averages() {
    let bars_for = |src: &str| lang::warmup_bars(&check(src).unwrap(), &[]);
    assert_eq!(bars_for("indicator \"x\"\nplot(close)"), 0);
    assert!(bars_for("indicator \"x\"\nplot(ta.sma(close, 600))") >= 600);
    assert!(
        bars_for("indicator \"x\"\nlet n = input.int(\"n\", 400)\nplot(ta.ema(close, n))") >= 3200
    );
}
