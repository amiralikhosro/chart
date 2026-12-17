//! Fail on the audited revision, pass with the fixes.
#![allow(clippy::float_cmp, clippy::cast_precision_loss)]
use lang::{Bars, check, run, warmup_bars};

fn plot(src: &str, close: &[f64], volume: &[f64]) -> Vec<f64> {
    let time: Vec<f64> = (0..close.len()).map(|i| i as f64 * 60.0).collect();
    let bars = Bars {
        time: &time,
        open: close,
        high: close,
        low: close,
        close,
        volume,
    };
    run(&check(src).unwrap(), &[], bars).plots[0].values.clone()
}

#[test]
fn and_or_update_ta_on_every_bar() {
    let close = [1.0, 3.0, 3.0, 3.0, 3.0]; // crosses 2 on bar 1 only
    let filter = [1.0, 0.0, 0.0, 1.0, 1.0];
    let out = plot(
        "indicator \"x\"\nlet s = volume > 0 and ta.crossover(close, 2)\nplot(s ? 1 : 0)",
        &close,
        &filter,
    );
    assert_eq!(out, [0.0; 5]);
}

#[test]
fn flat_prices_sit_exactly_on_their_average() {
    for tail in [0.1, 97.35, 4312.7] {
        let mut close: Vec<f64> = (0..200)
            .map(|i| tail * (1.0 + f64::from(i % 13) * 0.003))
            .collect();
        close.extend([tail; 60]);
        for ma in ["sma", "wma"] {
            let out = plot(
                &format!("indicator \"x\"\nplot(ta.{ma}(close, 20))"),
                &close,
                &close,
            );
            assert!(out[219..].iter().all(|&v| v == tail), "{ma} {tail}");
        }
    }
}

#[test]
fn warmup_adds_up_nested_windows_and_offsets() {
    let bars = |s: &str| warmup_bars(&check(&format!("indicator \"x\"\n{s}")).unwrap(), &[]);
    assert!(bars("alert(close > close[700], \"m\")") > 700);
    assert!(bars("let a = ta.sma(close, 400)\nalert(a >= ta.lowest(a, 400), \"m\")") >= 800);
    assert!(bars("let a = ta.sma(close, 300)\nalert(a[250] > 0, \"m\")") >= 550);
}

#[test]
fn brick_times_increase_and_point_and_figure_ignores_the_price_scale() {
    let b = engine_core::renko(&[100, 101, 102], &[10.0, 13.0, 14.0], &[1.0; 3], 1.0).unwrap();
    assert!(b.time.windows(2).all(|w| w[0] < w[1]), "{:?}", b.time);
    let close: Vec<f64> = (0..400)
        .map(|i| 100.0 + 5.0 * (f64::from(i) * 0.1).sin())
        .collect();
    let cols = |k: f64| {
        let c: Vec<f64> = close.iter().map(|v| v * k).collect();
        let t: Vec<i64> = (0..400).map(|i| i * 60).collect();
        engine_core::point_and_figure(&t, &c, &c, &c, &c, 0.5 * k, 3)
            .unwrap()
            .time
            .len()
    };
    assert_eq!(cols(1e-8), cols(1.0));
}

#[test]
fn else_may_start_a_line() {
    assert!(
        check(
            "indicator \"x\"\nvar a = 0\nif close > open {\n a := 1\n}\nelse {\n a := 2\n}\nplot(a)"
        )
        .is_ok()
    );
}

#[test]
fn ignored_options_and_na_comparisons_are_warned_about() {
    for bad in [
        "plot(close, width: close)",
        "plot(close, style: histogram)",
        "hline(70, color: \"red\")\nplot(close)",
        "plot(close == na ? 1 : 0)",
    ] {
        match check(&format!("indicator \"x\"\n{bad}")) {
            Ok(c) => assert_eq!(c.warnings.len(), 1, "{bad}"),
            Err(e) => assert!(!e.is_empty(), "{bad}"),
        }
    }
}

#[test]
fn max_and_min_of_na_are_na() {
    let out = plot(
        "indicator \"x\"\nplot(math.max(na, 5) + math.min(5, na))",
        &[1.0],
        &[1.0],
    );
    assert!(out[0].is_nan());
}

#[test]
fn common_mistakes_say_what_to_write_instead() {
    for (src, want) in [
        ("plot(sma(close, 14))", "did you mean `ta.sma`?"),
        ("plot(ta.smaa(close, 14))", "did you mean `ta.sma`?"),
        ("plot(clsoe)", "did you mean `close`?"),
        ("plot(Close)", "did you mean `close`?"),
        (
            "let fast = ta.ema(close, 5)\nplot(fsat)",
            "did you mean `fast`?",
        ),
        ("plot(close, color=color.red)", "use `:`"),
        ("plot(close > 1 && close < 3 ? 1 : 0)", "use `and`"),
        ("plot(!true ? 1 : 0)", "use `not`"),
        ("plot(close ^ 2)", "math.pow"),
        ("var a = 0\na += 1", "`a := a + …`"),
        ("var a = 0\na++", "`a := a + …`"),
        ("for i = 0 to 5", "no loops"),
        ("if close = open {\n}", "use `==`"),
        ("if close > open\nplot(close)", "braces"),
        ("f(x) => x * 2", "can't define functions"),
        ("plot(30 < close < 70 ? 1 : 0)", "`,` or `)`"),
        ("let b = 30 < close < 70", "don't chain"),
        ("plot(ta.sma(close, 14)\nlet a = 1", "never closed"),
        ("if close > open {\nlet a = 1", "never closed"),
        ("# note", "`//`"),
        ("/* note */", "`//`"),
        ("let a = “x”", "straight quotes"),
    ] {
        let e = check(&format!("indicator \"x\"\n{src}"))
            .err()
            .unwrap_or_else(|| panic!("{src}"));
        assert!(e[0].message.contains(want), "{src}: {}", e[0].message);
    }
    let e = check("indicator(\"x\", overlay: true)\nplot(close)").unwrap_err();
    assert!(
        e[0].message.contains("indicator \"Name\""),
        "{}",
        e[0].message
    );
    // Nothing close: no guess.
    let e = check("indicator \"x\"\nplot(zzzzzz)").unwrap_err();
    assert_eq!(e[0].message, "unknown name `zzzzzz`");
}

#[test]
fn a_failed_declaration_is_reported_once() {
    let e = check("indicator \"x\"\nlet a = ta.smaa(close, 9)\nplot(a)\nplot(a + 1)\nplot(a[1])")
        .unwrap_err();
    assert_eq!(e.len(), 1, "{e:?}");
    let e = check("indicator \"x\"\nlet n = input.int(14, \"Length\")\nplot(ta.sma(close, 3) + n)")
        .unwrap_err();
    assert_eq!(e.len(), 1, "{e:?}");
}

#[test]
fn pasted_invisible_characters_are_spaces() {
    assert!(check("\u{feff}indicator \"x\"\nplot(close\u{a0}+ 1)").is_ok());
}

/// Deterministic token soup: whatever is typed, the compiler answers (no panic, no hang), and
/// what it accepts runs.
#[test]
fn random_scripts_never_panic() {
    const WORDS: &[&str] = &[
        "let",
        "var",
        "a",
        "b",
        "close",
        "ta.sma",
        "ta.crossover",
        "input.int",
        "(",
        ")",
        "{",
        "}",
        "[",
        "]",
        ",",
        ":",
        "?",
        "=",
        ":=",
        "+",
        "-",
        "*",
        "/",
        "%",
        "==",
        "<",
        ">",
        "and",
        "or",
        "not",
        "na",
        "true",
        "1",
        "14",
        "0",
        "1e308",
        "\"t\"",
        "#e5484d",
        "\n",
        "\n",
        "plot",
        "if",
        "else",
        "alert",
        "line",
        "strategy.entry",
        "math.max",
        ".",
        "bar_index",
    ];
    let mut seed = 0x9e37_79b9_7f4a_7c15_u64;
    let mut next = |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        usize::try_from(seed % n as u64).unwrap()
    };
    let series: Vec<f64> = (0..40).map(|i| 100.0 + f64::from(i % 7)).collect();
    let bars = Bars {
        time: &series,
        open: &series,
        high: &series,
        low: &series,
        close: &series,
        volume: &series,
    };
    let mut ran = 0;
    for _ in 0..20_000 {
        let mut src = String::from("indicator \"x\"\nplot(");
        for _ in 0..next(12) {
            src += WORDS[next(WORDS.len())];
            src += " ";
        }
        src += ")";
        if let Ok(c) = check(&src) {
            let _ = warmup_bars(&c, &[]);
            let _ = run(&c, &[], bars);
            ran += 1;
        }
    }
    assert!(ran > 50, "only {ran} scripts compiled");
}
