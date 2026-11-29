//! The builtin table: used by the checker and exported to the editor for completion/docs.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Ty {
    Num,
    Bool,
    Color,
    Str,
    /// `na`: fits any value type.
    Na,
    /// Statement-only calls (plot, strategy.entry…).
    Void,
}

impl Ty {
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Ty::Num => "number",
            Ty::Bool => "bool",
            Ty::Color => "color",
            Ty::Str => "string",
            Ty::Na => "na",
            Ty::Void => "nothing",
        }
    }
    /// Can a value of type `self` be used where `want` is expected?
    #[must_use]
    pub fn fits(self, want: Ty) -> bool {
        self == want || (self == Ty::Na && matches!(want, Ty::Num | Ty::Color | Ty::Bool))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Param {
    pub name: &'static str,
    pub ty: Ty,
    /// Must be known before the run (literal, `let` constant or input).
    #[serde(rename = "const")]
    pub constant: bool,
    pub optional: bool,
}

const fn p(name: &'static str, ty: Ty) -> Param {
    Param {
        name,
        ty,
        constant: false,
        optional: false,
    }
}
const fn c(name: &'static str, ty: Ty) -> Param {
    Param {
        name,
        ty,
        constant: true,
        optional: false,
    }
}
const fn opt(name: &'static str, ty: Ty) -> Param {
    Param {
        name,
        ty,
        constant: false,
        optional: true,
    }
}
const fn copt(name: &'static str, ty: Ty) -> Param {
    Param {
        name,
        ty,
        constant: true,
        optional: true,
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Func {
    pub name: &'static str,
    pub params: &'static [Param],
    pub ret: Ty,
    pub doc: &'static str,
}

use Ty::{Bool as B, Color as C, Num as N, Str as S, Void as V};

pub const FUNCS: &[Func] = &[
    Func {
        name: "plot",
        params: &[
            p("series", N),
            copt("title", S),
            opt("color", C),
            copt("width", N),
            copt("style", S),
        ],
        ret: V,
        doc: "Draw a series. style: \"line\" (default), \"histogram\", \"area\".",
    },
    Func {
        name: "hline",
        params: &[c("price", N), copt("title", S), copt("color", C)],
        ret: V,
        doc: "Horizontal guide line at a fixed price.",
    },
    Func {
        name: "input.int",
        params: &[
            c("title", S),
            c("default", N),
            copt("min", N),
            copt("max", N),
            copt("step", N),
        ],
        ret: N,
        doc: "Whole-number setting shown in the indicator's settings.",
    },
    Func {
        name: "input.float",
        params: &[
            c("title", S),
            c("default", N),
            copt("min", N),
            copt("max", N),
            copt("step", N),
        ],
        ret: N,
        doc: "Decimal setting.",
    },
    Func {
        name: "input.bool",
        params: &[c("title", S), c("default", B)],
        ret: B,
        doc: "On/off setting.",
    },
    Func {
        name: "is_na",
        params: &[p("value", N)],
        ret: B,
        doc: "True when the value is na.",
    },
    Func {
        name: "nz",
        params: &[p("value", N), opt("replacement", N)],
        ret: N,
        doc: "Replaces na with `replacement` (default 0).",
    },
    Func {
        name: "math.abs",
        params: &[p("x", N)],
        ret: N,
        doc: "Absolute value.",
    },
    Func {
        name: "math.max",
        params: &[p("a", N), p("b", N)],
        ret: N,
        doc: "Larger of two values.",
    },
    Func {
        name: "math.min",
        params: &[p("a", N), p("b", N)],
        ret: N,
        doc: "Smaller of two values.",
    },
    Func {
        name: "math.sqrt",
        params: &[p("x", N)],
        ret: N,
        doc: "Square root.",
    },
    Func {
        name: "math.log",
        params: &[p("x", N)],
        ret: N,
        doc: "Natural logarithm.",
    },
    Func {
        name: "math.exp",
        params: &[p("x", N)],
        ret: N,
        doc: "e^x.",
    },
    Func {
        name: "math.pow",
        params: &[p("base", N), p("exponent", N)],
        ret: N,
        doc: "base^exponent.",
    },
    Func {
        name: "math.round",
        params: &[p("x", N)],
        ret: N,
        doc: "Round to the nearest whole number.",
    },
    Func {
        name: "math.floor",
        params: &[p("x", N)],
        ret: N,
        doc: "Round down.",
    },
    Func {
        name: "math.ceil",
        params: &[p("x", N)],
        ret: N,
        doc: "Round up.",
    },
    Func {
        name: "math.sign",
        params: &[p("x", N)],
        ret: N,
        doc: "-1, 0 or 1.",
    },
    Func {
        name: "color.rgb",
        params: &[p("r", N), p("g", N), p("b", N), opt("alpha", N)],
        ret: C,
        doc: "Color from 0–255 channels; alpha 0–1 (default 1).",
    },
    Func {
        name: "ta.sma",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "Simple moving average.",
    },
    Func {
        name: "ta.ema",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "Exponential moving average (SMA-seeded).",
    },
    Func {
        name: "ta.wma",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "Linearly weighted moving average.",
    },
    Func {
        name: "ta.rma",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "Wilder's moving average (alpha = 1/length, SMA-seeded).",
    },
    Func {
        name: "ta.rsi",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "Relative strength index (Wilder).",
    },
    Func {
        name: "ta.stdev",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "Population standard deviation.",
    },
    Func {
        name: "ta.highest",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "Highest value over the last `length` bars.",
    },
    Func {
        name: "ta.lowest",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "Lowest value over the last `length` bars.",
    },
    Func {
        name: "ta.change",
        params: &[p("source", N), copt("length", N)],
        ret: N,
        doc: "source - source `length` bars ago (default 1).",
    },
    Func {
        name: "ta.roc",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "Rate of change, in percent.",
    },
    Func {
        name: "ta.tr",
        params: &[],
        ret: N,
        doc: "True range.",
    },
    Func {
        name: "ta.atr",
        params: &[c("length", N)],
        ret: N,
        doc: "Average true range (Wilder).",
    },
    Func {
        name: "ta.cum",
        params: &[p("source", N)],
        ret: N,
        doc: "Cumulative sum.",
    },
    Func {
        name: "ta.crossover",
        params: &[p("a", N), p("b", N)],
        ret: B,
        doc: "a crosses above b on this bar.",
    },
    Func {
        name: "ta.crossunder",
        params: &[p("a", N), p("b", N)],
        ret: B,
        doc: "a crosses below b on this bar.",
    },
    Func {
        name: "ta.cross",
        params: &[p("a", N), p("b", N)],
        ret: B,
        doc: "a crosses b (either way) on this bar.",
    },
    Func {
        name: "ta.pivothigh",
        params: &[p("source", N), c("left", N), c("right", N)],
        ret: N,
        doc: "The pivot high confirmed on this bar: the value `right` bars ago when it is above the `left` bars before it and not below the `right` bars after it; na otherwise. Draw it at bar_index - right.",
    },
    Func {
        name: "ta.pivotlow",
        params: &[p("source", N), c("left", N), c("right", N)],
        ret: N,
        doc: "The pivot low confirmed on this bar: the value `right` bars ago when it is below the `left` bars before it and not above the `right` bars after it; na otherwise.",
    },
    Func {
        name: "ta.highestbars",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "How many bars ago the highest value of the last `length` bars was (0 = this bar).",
    },
    Func {
        name: "ta.lowestbars",
        params: &[p("source", N), c("length", N)],
        ret: N,
        doc: "How many bars ago the lowest value of the last `length` bars was (0 = this bar).",
    },
    Func {
        name: "line",
        params: &[
            p("x1", N),
            p("y1", N),
            p("x2", N),
            p("y2", N),
            opt("color", C),
            copt("width", N),
            copt("style", S),
            copt("extend", S),
        ],
        ret: V,
        doc: "Draw a line between two points; x is a bar_index (may lie in the future). style: \"solid\", \"dashed\", \"dotted\". extend: \"none\", \"right\", \"both\". Each call adds a line; the newest 500 are kept.",
    },
    Func {
        name: "label",
        params: &[
            p("x", N),
            p("y", N),
            c("text", S),
            opt("color", C),
            copt("position", S),
        ],
        ret: V,
        doc: "Draw a text label at a bar_index and price. `{}` in the text shows the price. position: \"above\" (default), \"below\", \"center\". The newest 500 are kept.",
    },
    Func {
        name: "box",
        params: &[
            p("x1", N),
            p("top", N),
            p("x2", N),
            p("bottom", N),
            opt("color", C),
        ],
        ret: V,
        doc: "Draw a filled rectangle between two bar_index values and two prices. The newest 500 are kept.",
    },
    Func {
        name: "alert",
        params: &[p("condition", B), c("message", S)],
        ret: V,
        doc: "Alert condition: when it is true on a closed bar, an alert set on this script fires with `message`.",
    },
    Func {
        name: "strategy.entry",
        params: &[c("id", S), p("direction", N)],
        ret: V,
        doc: "Enter (or reverse into) a position at the next bar's open. direction: strategy.long / strategy.short.",
    },
    Func {
        name: "strategy.close",
        params: &[c("id", S)],
        ret: V,
        doc: "Close the position opened by entry `id` at the next bar's open.",
    },
    Func {
        name: "strategy.close_all",
        params: &[],
        ret: V,
        doc: "Close any open position at the next bar's open.",
    },
];

/// Builtin series and constants.
pub const VALUES: &[(&str, Ty, &str)] = &[
    ("open", N, "Bar open."),
    ("high", N, "Bar high."),
    ("low", N, "Bar low."),
    ("close", N, "Bar close."),
    ("volume", N, "Bar volume."),
    ("time", N, "Bar open time, UNIX seconds (UTC)."),
    ("bar_index", N, "Bar number, 0 for the first bar."),
    (
        "last_bar_index",
        N,
        "bar_index of the newest bar: `if bar_index == last_bar_index` draws once.",
    ),
    ("hl2", N, "(high + low) / 2"),
    ("hlc3", N, "(high + low + close) / 3"),
    ("ohlc4", N, "(open + high + low + close) / 4"),
    ("strategy.long", N, "Long direction for strategy.entry."),
    ("strategy.short", N, "Short direction for strategy.entry."),
    ("color.red", C, "#e5484d"),
    ("color.green", C, "#30a46c"),
    ("color.blue", C, "#2f8cf0"),
    ("color.orange", C, "#f0b429"),
    ("color.purple", C, "#a855f7"),
    ("color.teal", C, "#14b8a6"),
    ("color.yellow", C, "#facc15"),
    ("color.gray", C, "#94a3b8"),
    ("color.white", C, "#ffffff"),
    ("color.black", C, "#000000"),
];

#[must_use]
pub fn func(name: &str) -> Option<&'static Func> {
    FUNCS.iter().find(|f| f.name == name)
}

#[must_use]
pub fn value(name: &str) -> Option<(Ty, &'static str)> {
    VALUES
        .iter()
        .find(|(n, _, _)| *n == name)
        .map(|(_, t, d)| (*t, *d))
}

/// Named colors as packed RGBA.
#[must_use]
pub fn color_value(name: &str) -> Option<u32> {
    let hex = value(name)?.1.strip_prefix('#')?;
    u32::from_str_radix(hex, 16).ok().map(|v| (v << 8) | 0xff)
}
