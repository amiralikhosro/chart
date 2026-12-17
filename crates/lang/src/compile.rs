//! Name resolution, type checking and lowering to a slot-indexed IR.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::ast::{Arg, BinOp, Expr, ExprKind, Kind, Program, Stmt};
use crate::builtins::{self, Func, Ty};
use crate::span::{Diagnostic, Span};

/// A value known before the run: a literal, or an input (overridable per run).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ConstVal {
    Lit(f64),
    Input(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Series {
    Open,
    High,
    Low,
    Close,
    Volume,
    Time,
    BarIndex,
    LastBarIndex,
    Hl2,
    Hlc3,
    Ohlc4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MathFn {
    Abs,
    Max,
    Min,
    Sqrt,
    Log,
    Exp,
    Pow,
    Round,
    Floor,
    Ceil,
    Sign,
    IsNa,
    Nz,
    Rgb,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaKind {
    Sma,
    Ema,
    Wma,
    Rma,
    Rsi,
    Stdev,
    Highest,
    Lowest,
    Change,
    Roc,
    Tr,
    Atr,
    Cum,
    Crossover,
    Crossunder,
    Cross,
    PivotHigh,
    PivotLow,
    HighestBars,
    LowestBars,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Const(ConstVal),
    Na,
    Series(Series),
    SeriesAt(Series, Box<Node>),
    Slot(usize),
    SlotAt(usize, Box<Node>),
    Neg(Box<Node>),
    Not(Box<Node>),
    Bin(BinOp, Box<Node>, Box<Node>),
    Ternary(Box<Node>, Box<Node>, Box<Node>),
    Math(MathFn, Vec<Node>),
    /// Stateful TA call site `state` (index into `Compiled::ta`).
    Ta(usize, Vec<Node>),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Op {
    Set(usize, Node),
    /// `var` initializer: runs only while the slot has never been set.
    Init(usize, Node),
    If(Node, Vec<Op>, Vec<Op>),
    Plot {
        plot: usize,
        value: Node,
        color: Option<Node>,
    },
    Entry {
        id: String,
        direction: Node,
    },
    Close {
        id: String,
    },
    CloseAll,
    /// Records the bar for alert condition `index` when `cond` is true.
    Alert {
        index: usize,
        cond: Node,
    },
    /// Adds a script drawing (line, label or box) built from this bar's values.
    Draw(Draw),
}

/// Line dash, in the order the chart renderer uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LineStyle {
    Solid,
    Dashed,
    Dotted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Extend {
    None,
    Right,
    Both,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LabelPosition {
    Above,
    Below,
    Center,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Draw {
    Line {
        pts: [Node; 4],
        color: Option<Node>,
        width: f64,
        style: LineStyle,
        extend: Extend,
    },
    Label {
        x: Node,
        y: Node,
        text: String,
        color: Option<Node>,
        position: LabelPosition,
    },
    Box {
        pts: [Node; 4],
        color: Option<Node>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertInfo {
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TaSpec {
    pub kind: TaKind,
    pub length: ConstVal,
    /// Second fixed length (pivots: `right`).
    pub length2: ConstVal,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputInfo {
    pub title: String,
    pub kind: &'static str,
    pub default: f64,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlotInfo {
    pub title: String,
    pub style: String,
    pub width: f64,
    /// Constant color (packed RGBA) when the color doesn't vary per bar.
    pub color: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HlineInfo {
    pub price: f64,
    pub title: String,
    pub color: Option<u32>,
    #[serde(skip)]
    pub price_const: Option<ConstVal>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StrategyConfig {
    pub initial_capital: f64,
    pub qty_percent: f64,
    pub commission_percent: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub kind: &'static str,
    pub name: String,
    pub overlay: bool,
    pub inputs: Vec<InputInfo>,
    pub plots: Vec<PlotInfo>,
    pub hlines: Vec<HlineInfo>,
    pub strategy: Option<StrategyConfig>,
    /// `alert(…)` conditions, in source order.
    pub alerts: Vec<AlertInfo>,
}

#[derive(Debug, Clone)]
pub struct Compiled {
    pub meta: Meta,
    pub ops: Vec<Op>,
    pub slots: usize,
    pub ta: Vec<TaSpec>,
    pub warnings: Vec<Diagnostic>,
}

/// `ta.*` call sites per script: each keeps a window of up to `ta::MAX_LENGTH` bars and runs
/// on every bar, so this bounds what one script (possibly another user's) can cost.
pub const MAX_TA_CALLS: usize = 128;
/// Each of these allocates a number (or more) per bar, and WASM memory never shrinks.
pub const MAX_PLOTS: usize = 64;
pub const MAX_VARIABLES: usize = 500;
/// `strategy.*` order statements: each can open and close a trade on every bar.
pub const MAX_ORDER_CALLS: usize = 64;
/// Every trade of a backtest carries its entry's id.
pub const MAX_ID_LENGTH: usize = 64;

/// ` (did you mean `x`?)` for the candidate a mistyped name most likely stands for.
fn closest<'a>(name: &str, candidates: impl Iterator<Item = &'a str>) -> String {
    let lower = name.to_lowercase();
    let tail = |s: &str| s.rsplit('.').next().unwrap_or(s).to_owned();
    let allowed = match lower.chars().count() {
        0..=2 => 0,
        3..=4 => 1,
        _ => 2,
    };
    candidates
        .filter_map(|c| {
            // `sma` for `ta.sma` and `Close` for `close` beat a typo.
            let d = if c.to_lowercase() == lower || (!name.contains('.') && tail(c) == lower) {
                0
            } else {
                1 + distance(&lower, c)
            };
            (d <= allowed + usize::from(allowed > 0)).then_some((d, c))
        })
        .min()
        .map_or_else(String::new, |(_, c)| format!(" (did you mean `{c}`?)"))
}

/// Edit distance, counting two swapped neighbours as one mistake.
fn distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().take(64).collect(), b.chars().collect());
    let mut d = vec![vec![0; b.len() + 1]; a.len() + 1];
    for i in 0..=a.len() {
        for j in 0..=b.len() {
            d[i][j] = if i == 0 || j == 0 {
                i + j
            } else {
                let change = d[i - 1][j - 1] + usize::from(a[i - 1] != b[j - 1]);
                let mut v = change.min(d[i - 1][j] + 1).min(d[i][j - 1] + 1);
                if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                    v = v.min(d[i - 2][j - 2] + 1);
                }
                v
            };
        }
    }
    d[a.len()][b.len()]
}

#[derive(Debug, Clone, Copy)]
enum Binding {
    Slot { slot: usize, ty: Ty, var: bool },
    Const { value: ConstVal, ty: Ty },
}

struct Checker {
    scopes: Vec<HashMap<String, Binding>>,
    slots: usize,
    ta: Vec<TaSpec>,
    inputs: Vec<InputInfo>,
    plots: Vec<PlotInfo>,
    hlines: Vec<HlineInfo>,
    alerts: Vec<AlertInfo>,
    errors: Vec<Diagnostic>,
    warnings: Vec<Diagnostic>,
    /// >0 while inside an if-branch or ternary branch.
    conditional: usize,
    /// line/label/box statements seen so far.
    drawing_calls: usize,
    order_calls: usize,
    strategy: bool,
    /// Names whose declaration had an error: reported once, not again at every use.
    failed: HashSet<String>,
}

/// Type-check and lower a parsed program. Collects every error it can find.
pub fn compile(program: &Program) -> Result<Compiled, Vec<Diagnostic>> {
    let mut c = Checker {
        scopes: vec![HashMap::new()],
        slots: 0,
        ta: Vec::new(),
        inputs: Vec::new(),
        plots: Vec::new(),
        hlines: Vec::new(),
        alerts: Vec::new(),
        errors: Vec::new(),
        warnings: Vec::new(),
        conditional: 0,
        drawing_calls: 0,
        order_calls: 0,
        failed: HashSet::new(),
        strategy: matches!(
            program.header.as_ref().map(|h| h.kind),
            Some(Kind::Strategy)
        ),
    };
    let (name, overlay, strategy) = c.header(program);
    let ops = c.block(&program.body, true);
    c.limits();
    if c.plots.is_empty() && c.hlines.is_empty() && c.drawing_calls == 0 && !c.strategy {
        c.warnings.push(Diagnostic::warning(
            Span {
                line: 1,
                col: 1,
                end_line: 1,
                end_col: 1,
            },
            "nothing is plotted: add plot(…) or a line/label/box",
        ));
    }
    if !c.errors.is_empty() {
        return Err(c.errors);
    }
    let kind = if c.strategy { "strategy" } else { "indicator" };
    Ok(Compiled {
        meta: Meta {
            kind,
            name,
            overlay,
            inputs: c.inputs,
            plots: c.plots,
            hlines: c.hlines,
            strategy,
            alerts: c.alerts,
        },
        ops,
        slots: c.slots,
        ta: c.ta,
        warnings: c.warnings,
    })
}

impl Checker {
    /// Caps on everything a run keeps per bar.
    fn limits(&mut self) {
        let start = Span {
            line: 1,
            col: 1,
            end_line: 1,
            end_col: 1,
        };
        for (n, max, what) in [
            (self.slots, MAX_VARIABLES, "variables"),
            (self.plots.len(), MAX_PLOTS, "plots"),
            (self.order_calls, MAX_ORDER_CALLS, "strategy orders"),
        ] {
            if n > max {
                self.err(
                    start,
                    format!("at most {max} {what} per script (this one has {n})"),
                );
            }
        }
    }

    fn err(&mut self, span: Span, msg: impl Into<String>) {
        self.errors.push(Diagnostic::error(span, msg));
    }

    fn header(&mut self, program: &Program) -> (String, bool, Option<StrategyConfig>) {
        let Some(h) = &program.header else {
            return ("Script".into(), false, None);
        };
        let mut overlay = false;
        let mut cfg = StrategyConfig {
            initial_capital: 10_000.0,
            qty_percent: 100.0,
            commission_percent: 0.0,
        };
        for a in &h.args {
            let Some(name) = &a.name else {
                self.err(
                    a.value.span,
                    "header settings are named, e.g. (overlay: true)",
                );
                continue;
            };
            let lit = |e: &Expr| match e.kind {
                ExprKind::Num(n) => Some(n),
                _ => None,
            };
            match (name.as_str(), h.kind) {
                ("overlay", _) => match a.value.kind {
                    ExprKind::Bool(b) => overlay = b,
                    _ => self.err(a.value.span, "overlay is true or false"),
                },
                ("initial_capital", Kind::Strategy) => match lit(&a.value) {
                    Some(n) if n > 0.0 => cfg.initial_capital = n,
                    _ => self.err(a.value.span, "initial_capital is a positive number"),
                },
                ("qty_percent", Kind::Strategy) => match lit(&a.value) {
                    Some(n) if n > 0.0 && n <= 100.0 => cfg.qty_percent = n,
                    _ => self.err(a.value.span, "qty_percent is a number in (0, 100]"),
                },
                ("commission_percent", Kind::Strategy) => match lit(&a.value) {
                    Some(n) if (0.0..10.0).contains(&n) => cfg.commission_percent = n,
                    _ => self.err(a.value.span, "commission_percent is a number in [0, 10)"),
                },
                (other, _) => self.err(a.value.span, format!("unknown setting `{other}`")),
            }
        }
        (
            h.name.clone(),
            overlay,
            (h.kind == Kind::Strategy).then_some(cfg),
        )
    }

    fn lookup(&self, name: &str) -> Option<Binding> {
        self.scopes.iter().rev().find_map(|s| s.get(name).copied())
    }

    fn declare(&mut self, name: &str, span: Span, b: Binding) {
        if builtins::value(name).is_some() || builtins::func(name).is_some() || name.contains('.') {
            self.err(span, format!("`{name}` is a builtin name; pick another"));
            return;
        }
        if self.scopes.last().is_some_and(|s| s.contains_key(name)) {
            self.err(span, format!("`{name}` is already declared here"));
            return;
        }
        self.scopes
            .last_mut()
            .expect("scope")
            .insert(name.to_owned(), b);
    }

    fn block(&mut self, stmts: &[Stmt], top: bool) -> Vec<Op> {
        if !top {
            self.scopes.push(HashMap::new());
        }
        let ops = stmts.iter().filter_map(|s| self.stmt(s, top)).collect();
        if !top {
            self.scopes.pop();
        }
        ops
    }

    fn stmt(&mut self, s: &Stmt, top: bool) -> Option<Op> {
        match s {
            Stmt::Let { name, value, span } => {
                // Inputs and literal numbers become constants (usable as TA lengths).
                let errors = self.errors.len();
                if let Some(cv) = self.as_const_binding(value, top) {
                    self.declare(name, *span, cv);
                    return None;
                }
                if self.errors.len() > errors {
                    self.failed.insert(name.clone());
                    return None;
                }
                let (node, ty) = self.declared_value(name, value)?;
                let slot = self.new_slot();
                self.declare(
                    name,
                    *span,
                    Binding::Slot {
                        slot,
                        ty,
                        var: false,
                    },
                );
                Some(Op::Set(slot, node))
            }
            Stmt::Var { name, value, span } => {
                let (node, ty) = self.declared_value(name, value)?;
                let slot = self.new_slot();
                self.declare(
                    name,
                    *span,
                    Binding::Slot {
                        slot,
                        ty,
                        var: true,
                    },
                );
                Some(Op::Init(slot, node))
            }
            Stmt::Reassign { name, value, span } => {
                let Some(b) = self.lookup(name) else {
                    self.unknown(name, *span);
                    return None;
                };
                let Binding::Slot {
                    slot,
                    ty,
                    var: true,
                } = b
                else {
                    self.err(
                        *span,
                        format!(
                            "`{name}` is not a `var`; only `var` variables can be updated with `:=`"
                        ),
                    );
                    return None;
                };
                let (node, vty) = self.expr(value)?;
                if !vty.fits(ty) {
                    self.err(
                        value.span,
                        format!("`{name}` holds a {}, not a {}", ty.name(), vty.name()),
                    );
                }
                Some(Op::Set(slot, node))
            }
            Stmt::If {
                cond,
                then,
                otherwise,
                ..
            } => {
                let (c, ty) = self.expr(cond)?;
                if !ty.fits(Ty::Bool) {
                    self.err(
                        cond.span,
                        format!("an `if` condition must be true/false, not a {}", ty.name()),
                    );
                }
                self.conditional += 1;
                let a = self.block(then, false);
                let b = self.block(otherwise, false);
                self.conditional -= 1;
                Some(Op::If(c, a, b))
            }
            Stmt::Expr(e) => match &e.kind {
                ExprKind::Call(name, args)
                    if builtins::func(name).is_some_and(|f| f.ret == Ty::Void) =>
                {
                    self.statement_call(name, args, e.span, top)
                }
                _ => {
                    self.err(
                        e.span,
                        "this value isn't used: assign it with `let`, or plot(…) it",
                    );
                    None
                }
            },
        }
    }

    /// The value of a `let`/`var`; a failed one is remembered so its uses stay quiet.
    fn declared_value(&mut self, name: &str, value: &Expr) -> Option<(Node, Ty)> {
        let v = self
            .expr(value)
            .and_then(|(n, ty)| Some((n, self.value_ty(ty, value.span)?)));
        if v.is_none() {
            self.failed.insert(name.to_owned());
        }
        v
    }

    fn unknown(&mut self, name: &str, span: Span) {
        if self.failed.contains(name) {
            return;
        }
        let own = self
            .scopes
            .iter()
            .flat_map(|s| s.keys().map(String::as_str));
        let hint = closest(name, builtins::VALUES.iter().map(|v| v.0).chain(own));
        self.err(span, format!("unknown name `{name}`{hint}"));
    }

    fn new_slot(&mut self) -> usize {
        self.slots += 1;
        self.slots - 1
    }

    fn value_ty(&mut self, ty: Ty, span: Span) -> Option<Ty> {
        match ty {
            Ty::Na => Some(Ty::Num),
            Ty::Str => {
                self.err(span, "text can only be used for titles and ids, not stored");
                None
            }
            Ty::Void => {
                self.err(span, "this call doesn't return a value");
                None
            }
            t => Some(t),
        }
    }

    /// `let x = 14` / `let len = input.int(…)` → a constant binding.
    fn as_const_binding(&mut self, value: &Expr, top: bool) -> Option<Binding> {
        match &value.kind {
            ExprKind::Num(n) => Some(Binding::Const {
                value: ConstVal::Lit(*n),
                ty: Ty::Num,
            }),
            ExprKind::Neg(inner) => match inner.kind {
                ExprKind::Num(n) => Some(Binding::Const {
                    value: ConstVal::Lit(-n),
                    ty: Ty::Num,
                }),
                _ => None,
            },
            ExprKind::Call(name, args) if name.starts_with("input.") => {
                if !top {
                    self.err(
                        value.span,
                        "inputs are declared at the top level of the script",
                    );
                    return None;
                }
                let f = builtins::func(name)?;
                let args = self.bind_args(f, args, value.span)?;
                let title = if let Some(ExprKind::Str(s)) =
                    args.first().and_then(|a| a.as_ref()).map(|e| &e.kind)
                {
                    s.clone()
                } else {
                    self.err(value.span, "the input title must be a text literal");
                    return None;
                };
                let num = |e: Option<Option<&Expr>>| -> Option<f64> {
                    match e??.kind {
                        ExprKind::Num(n) => Some(n),
                        ExprKind::Neg(ref inner) => match inner.kind {
                            ExprKind::Num(n) => Some(-n),
                            _ => None,
                        },
                        ExprKind::Bool(b) => Some(f64::from(u8::from(b))),
                        _ => None,
                    }
                };
                let Some(default) = num(args.get(1).copied()) else {
                    self.err(value.span, "the input default must be a literal");
                    return None;
                };
                let (kind, ty) = match name.as_str() {
                    "input.int" => ("int", Ty::Num),
                    "input.float" => ("float", Ty::Num),
                    _ => ("bool", Ty::Bool),
                };
                self.inputs.push(InputInfo {
                    title,
                    kind,
                    default,
                    min: num(args.get(2).copied()),
                    max: num(args.get(3).copied()),
                    step: num(args.get(4).copied()),
                });
                Some(Binding::Const {
                    value: ConstVal::Input(self.inputs.len() - 1),
                    ty,
                })
            }
            _ => None,
        }
    }

    /// Positional + named arguments → one slot per parameter (None = omitted optional).
    fn bind_args<'e>(
        &mut self,
        f: &Func,
        args: &'e [Arg],
        span: Span,
    ) -> Option<Vec<Option<&'e Expr>>> {
        let mut out: Vec<Option<&Expr>> = vec![None; f.params.len()];
        let mut positional = 0;
        let mut seen_named = false;
        for a in args {
            let idx = if let Some(n) = &a.name {
                seen_named = true;
                if let Some(i) = f.params.iter().position(|p| p.name == n) {
                    i
                } else {
                    let names: Vec<_> = f.params.iter().map(|p| p.name).collect();
                    self.err(
                        a.value.span,
                        format!(
                            "{} has no parameter `{n}` (it takes: {})",
                            f.name,
                            names.join(", ")
                        ),
                    );
                    return None;
                }
            } else {
                if seen_named {
                    self.err(a.value.span, "positional arguments go before named ones");
                    return None;
                }
                positional += 1;
                positional - 1
            };
            if idx >= f.params.len() {
                self.err(
                    a.value.span,
                    format!("{} takes at most {} arguments", f.name, f.params.len()),
                );
                return None;
            }
            if out[idx].is_some() {
                self.err(
                    a.value.span,
                    format!("`{}` is given twice", f.params[idx].name),
                );
                return None;
            }
            out[idx] = Some(&a.value);
        }
        for (i, p) in f.params.iter().enumerate() {
            if out[i].is_none() && !p.optional {
                self.err(span, format!("{} needs `{}`", f.name, p.name));
                return None;
            }
            // Output options and input limits are read once; anything else is ignored.
            if let Some(e) = out[i]
                && p.constant
                && !f.name.starts_with("ta.")
                && !(f.name == "hline" && p.name == "price")
            {
                let ok = match p.ty {
                    Ty::Str => matches!(e.kind, ExprKind::Str(_)),
                    Ty::Bool => matches!(e.kind, ExprKind::Bool(_)),
                    Ty::Color => match &e.kind {
                        ExprKind::Color(_) => true,
                        ExprKind::Name(n) => builtins::color_value(n).is_some(),
                        _ => false,
                    },
                    _ => match &e.kind {
                        ExprKind::Num(_) => true,
                        ExprKind::Neg(i) => matches!(i.kind, ExprKind::Num(_)),
                        _ => false,
                    },
                };
                if !ok {
                    let want = match p.ty {
                        Ty::Str => "text in quotes",
                        Ty::Bool => "true or false",
                        Ty::Color => "a fixed color, e.g. #e5484d or color.red",
                        _ => "a plain number",
                    };
                    // A warning: scripts saved before this check must keep running.
                    self.warnings.push(Diagnostic::warning(
                        e.span,
                        format!("{}: `{}` is ignored, it must be {want}", f.name, p.name),
                    ));
                }
            }
        }
        Some(out)
    }

    fn const_of(&mut self, e: &Expr) -> Option<ConstVal> {
        match &e.kind {
            ExprKind::Num(n) => Some(ConstVal::Lit(*n)),
            ExprKind::Neg(inner) => match inner.kind {
                ExprKind::Num(n) => Some(ConstVal::Lit(-n)),
                _ => None,
            },
            ExprKind::Name(n) => match self.lookup(n) {
                Some(Binding::Const { value, .. }) => Some(value),
                _ => None,
            },
            _ => None,
        }
    }

    /// An optional color argument (None when absent; a failed compile is already reported).
    fn color_arg(&mut self, e: Option<&Expr>) -> Option<Node> {
        let e = e?;
        let (n, ty) = self.expr(e)?;
        if !ty.fits(Ty::Color) {
            self.err(e.span, format!("color needs a color, not a {}", ty.name()));
        }
        Some(n)
    }

    /// Drawing statements per script are capped so a script can't flood the chart.
    fn count_drawing(&mut self, span: Span) -> Option<()> {
        self.drawing_calls += 1;
        if self.drawing_calls > 64 {
            self.err(span, "at most 64 line/label/box statements per script");
            return None;
        }
        Some(())
    }

    fn const_str(e: &Expr) -> Option<String> {
        match &e.kind {
            ExprKind::Str(s) => Some(s.clone()),
            _ => None,
        }
    }

    fn statement_call(&mut self, name: &str, args: &[Arg], span: Span, top: bool) -> Option<Op> {
        let f = builtins::func(name)?;
        let a = self.bind_args(f, args, span)?;
        match name {
            "plot" | "hline" if !top => {
                self.err(span, format!("{name}(…) goes at the top level (use a ternary or na for conditional values)"));
                None
            }
            "plot" => {
                let (value, ty) = self.expr(a[0]?)?;
                if !ty.fits(Ty::Num) {
                    self.err(
                        a[0]?.span,
                        format!("plot needs a number, not a {}", ty.name()),
                    );
                }
                let title = a[1]
                    .and_then(Self::const_str)
                    .unwrap_or_else(|| format!("Plot {}", self.plots.len() + 1));
                let width = a[3].and_then(|e| match e.kind {
                    ExprKind::Num(n) => Some(n.clamp(1.0, 4.0)),
                    _ => None,
                });
                let style = a[4]
                    .and_then(Self::const_str)
                    .unwrap_or_else(|| "line".into());
                if !matches!(style.as_str(), "line" | "histogram" | "area") {
                    self.err(a[4]?.span, "style is \"line\", \"histogram\" or \"area\"");
                }
                let (color, const_color) = match a[2] {
                    None => (None, None),
                    Some(e) => {
                        let (n, ty) = self.expr(e)?;
                        if !ty.fits(Ty::Color) {
                            self.err(e.span, format!("color needs a color, not a {}", ty.name()));
                        }
                        let constant = match &n {
                            // Color literals are packed RGBA stored exactly in an f64.
                            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                            Node::Const(ConstVal::Lit(v)) => Some(*v as u32),
                            _ => None,
                        };
                        (if constant.is_some() { None } else { Some(n) }, constant)
                    }
                };
                self.plots.push(PlotInfo {
                    title,
                    style,
                    width: width.unwrap_or(2.0),
                    color: const_color,
                });
                Some(Op::Plot {
                    plot: self.plots.len() - 1,
                    value,
                    color,
                })
            }
            "hline" => {
                let Some(price) = self.const_of(a[0]?) else {
                    self.err(
                        a[0]?.span,
                        "hline needs a fixed price (a number or an input)",
                    );
                    return None;
                };
                let title = a[1].and_then(Self::const_str).unwrap_or_default();
                let color = a[2].and_then(|e| match &e.kind {
                    ExprKind::Color(c) => Some(*c),
                    ExprKind::Name(n) => builtins::color_value(n),
                    _ => None,
                });
                let fixed = match price {
                    ConstVal::Lit(v) => v,
                    ConstVal::Input(i) => self.inputs[i].default,
                };
                self.hlines.push(HlineInfo {
                    price: fixed,
                    title,
                    color,
                    price_const: Some(price),
                });
                None
            }
            "alert" => {
                let (cond, ty) = self.expr(a[0]?)?;
                if !ty.fits(Ty::Bool) {
                    self.err(
                        a[0]?.span,
                        format!("alert needs a condition (true/false), not a {}", ty.name()),
                    );
                }
                let message = Self::const_str(a[1]?).or_else(|| {
                    self.err(a[1]?.span, "the alert message is a text literal");
                    None
                })?;
                if self.alerts.len() >= 16 {
                    self.err(span, "at most 16 alert conditions per script");
                    return None;
                }
                self.alerts.push(AlertInfo { message });
                Some(Op::Alert {
                    index: self.alerts.len() - 1,
                    cond,
                })
            }
            "line" | "box" => {
                let mut pts = Vec::with_capacity(4);
                for e in &a[..4] {
                    let e = (*e)?;
                    let (n, ty) = self.expr(e)?;
                    if !ty.fits(Ty::Num) {
                        self.err(
                            e.span,
                            format!("{name} coordinates are numbers, not a {}", ty.name()),
                        );
                    }
                    pts.push(n);
                }
                let pts: [Node; 4] = pts.try_into().ok()?;
                let color = self.color_arg(a[4]);
                self.count_drawing(span)?;
                if name == "box" {
                    return Some(Op::Draw(Draw::Box { pts, color }));
                }
                let width = a[5].and_then(|e| match e.kind {
                    ExprKind::Num(n) => Some(n.clamp(1.0, 4.0)),
                    _ => None,
                });
                let style = match a[6].and_then(Self::const_str).as_deref() {
                    None | Some("solid") => LineStyle::Solid,
                    Some("dashed") => LineStyle::Dashed,
                    Some("dotted") => LineStyle::Dotted,
                    Some(_) => {
                        self.err(a[6]?.span, "style is \"solid\", \"dashed\" or \"dotted\"");
                        LineStyle::Solid
                    }
                };
                let extend = match a[7].and_then(Self::const_str).as_deref() {
                    None | Some("none") => Extend::None,
                    Some("right") => Extend::Right,
                    Some("both") => Extend::Both,
                    Some(_) => {
                        self.err(a[7]?.span, "extend is \"none\", \"right\" or \"both\"");
                        Extend::None
                    }
                };
                Some(Op::Draw(Draw::Line {
                    pts,
                    color,
                    width: width.unwrap_or(1.0),
                    style,
                    extend,
                }))
            }
            "label" => {
                let (x, xt) = self.expr(a[0]?)?;
                let (y, yt) = self.expr(a[1]?)?;
                if !xt.fits(Ty::Num) || !yt.fits(Ty::Num) {
                    self.err(span, "label x and y are numbers");
                }
                let text = Self::const_str(a[2]?).or_else(|| {
                    self.err(
                        a[2]?.span,
                        "the label text is a text literal (`{}` shows the price)",
                    );
                    None
                })?;
                if text.chars().count() > 64 {
                    self.err(a[2]?.span, "label text is at most 64 characters");
                }
                let color = self.color_arg(a[3]);
                let position = match a[4].and_then(Self::const_str).as_deref() {
                    None | Some("above") => LabelPosition::Above,
                    Some("below") => LabelPosition::Below,
                    Some("center") => LabelPosition::Center,
                    Some(_) => {
                        self.err(a[4]?.span, "position is \"above\", \"below\" or \"center\"");
                        LabelPosition::Above
                    }
                };
                self.count_drawing(span)?;
                Some(Op::Draw(Draw::Label {
                    x,
                    y,
                    text,
                    color,
                    position,
                }))
            }
            _ if !self.strategy => {
                self.err(span, format!("{name} needs a `strategy \"…\"` header"));
                None
            }
            "strategy.entry" => {
                self.order_calls += 1;
                let id = Self::const_str(a[0]?)
                    .filter(|id| id.len() <= MAX_ID_LENGTH)
                    .or_else(|| {
                        self.err(a[0]?.span, "the entry id is a text literal");
                        None
                    })?;
                let (direction, ty) = self.expr(a[1]?)?;
                if !ty.fits(Ty::Num) {
                    self.err(a[1]?.span, "direction is strategy.long or strategy.short");
                }
                Some(Op::Entry { id, direction })
            }
            "strategy.close" => {
                self.order_calls += 1;
                let id = Self::const_str(a[0]?)
                    .filter(|id| id.len() <= MAX_ID_LENGTH)
                    .or_else(|| {
                        self.err(a[0]?.span, "the entry id is a text literal");
                        None
                    })?;
                Some(Op::Close { id })
            }
            "strategy.close_all" => {
                self.order_calls += 1;
                Some(Op::CloseAll)
            }
            _ => None,
        }
    }

    fn expr(&mut self, e: &Expr) -> Option<(Node, Ty)> {
        Some(match &e.kind {
            ExprKind::Num(n) => (Node::Const(ConstVal::Lit(*n)), Ty::Num),
            ExprKind::Bool(b) => (
                Node::Const(ConstVal::Lit(f64::from(u8::from(*b)))),
                Ty::Bool,
            ),
            ExprKind::Color(c) => (Node::Const(ConstVal::Lit(f64::from(*c))), Ty::Color),
            ExprKind::Na => (Node::Na, Ty::Na),
            ExprKind::Str(_) => {
                self.err(e.span, "text is only allowed as a title or an id");
                return None;
            }
            ExprKind::Name(n) => self.name(n, e.span)?,
            ExprKind::History(n, off) => {
                let (off_node, oty) = self.expr(off)?;
                if !oty.fits(Ty::Num) {
                    self.err(off.span, "a history offset is a number of bars");
                }
                if let Some(v) = fold(&off_node)
                    && (v < 0.0 || v.fract() != 0.0)
                {
                    self.err(
                        off.span,
                        "a history offset is a whole number ≥ 0 (no peeking into the future)",
                    );
                }
                if let Some(s) = series_of(n) {
                    (Node::SeriesAt(s, Box::new(off_node)), Ty::Num)
                } else {
                    match self.lookup(n) {
                        Some(Binding::Slot { slot, ty, .. }) => {
                            (Node::SlotAt(slot, Box::new(off_node)), ty)
                        }
                        Some(Binding::Const { value, ty }) => (Node::Const(value), ty),
                        None => {
                            self.unknown(n, e.span);
                            return None;
                        }
                    }
                }
            }
            ExprKind::Neg(inner) => {
                let (n, ty) = self.expr(inner)?;
                if !ty.fits(Ty::Num) {
                    self.err(inner.span, format!("can't negate a {}", ty.name()));
                }
                (Node::Neg(Box::new(n)), Ty::Num)
            }
            ExprKind::Not(inner) => {
                let (n, ty) = self.expr(inner)?;
                if !ty.fits(Ty::Bool) {
                    self.err(
                        inner.span,
                        format!("`not` needs true/false, not a {}", ty.name()),
                    );
                }
                (Node::Not(Box::new(n)), Ty::Bool)
            }
            ExprKind::Binary(op, l, r) => {
                let (a, at) = self.expr(l)?;
                let (b, bt) = self.expr(r)?;
                let ty = match op {
                    BinOp::Add | BinOp::Sub | BinOp::Mul | BinOp::Div | BinOp::Rem => {
                        if !at.fits(Ty::Num) || !bt.fits(Ty::Num) {
                            self.err(
                                e.span,
                                format!(
                                    "arithmetic needs numbers ({} and {})",
                                    at.name(),
                                    bt.name()
                                ),
                            );
                        }
                        Ty::Num
                    }
                    BinOp::Lt | BinOp::Le | BinOp::Gt | BinOp::Ge => {
                        if !at.fits(Ty::Num) || !bt.fits(Ty::Num) {
                            self.err(e.span, "only numbers can be ordered");
                        }
                        Ty::Bool
                    }
                    BinOp::Eq | BinOp::Ne => {
                        if at == Ty::Na || bt == Ty::Na {
                            self.warnings.push(Diagnostic::warning(
                                e.span,
                                if *op == BinOp::Eq {
                                    "comparing with `na` is never true: use `is_na(x)`"
                                } else {
                                    "comparing with `na` is always true: use `not is_na(x)`"
                                },
                            ));
                        }
                        if !(at.fits(bt) || bt.fits(at)) {
                            self.err(
                                e.span,
                                format!("can't compare a {} with a {}", at.name(), bt.name()),
                            );
                        }
                        Ty::Bool
                    }
                    BinOp::And | BinOp::Or => {
                        if !at.fits(Ty::Bool) || !bt.fits(Ty::Bool) {
                            self.err(e.span, "`and`/`or` need true/false values");
                        }
                        Ty::Bool
                    }
                };
                (Node::Bin(*op, Box::new(a), Box::new(b)), ty)
            }
            ExprKind::Ternary(c, a, b) => {
                let (cn, ct) = self.expr(c)?;
                if !ct.fits(Ty::Bool) {
                    self.err(c.span, "the condition before `?` must be true/false");
                }
                self.conditional += 1;
                let (an, at) = self.expr(a)?;
                let (bn, bt) = self.expr(b)?;
                self.conditional -= 1;
                let ty = if at == Ty::Na {
                    bt
                } else if bt == Ty::Na || at == bt {
                    at
                } else {
                    self.err(
                        e.span,
                        format!(
                            "both sides of `? :` must have the same type ({} vs {})",
                            at.name(),
                            bt.name()
                        ),
                    );
                    at
                };
                (Node::Ternary(Box::new(cn), Box::new(an), Box::new(bn)), ty)
            }
            ExprKind::Call(name, args) => self.call(name, args, e.span)?,
        })
    }

    fn name(&mut self, n: &str, span: Span) -> Option<(Node, Ty)> {
        if let Some(b) = self.lookup(n) {
            return Some(match b {
                Binding::Slot { slot, ty, .. } => (Node::Slot(slot), ty),
                Binding::Const { value, ty } => (Node::Const(value), ty),
            });
        }
        if let Some(s) = series_of(n) {
            return Some((Node::Series(s), Ty::Num));
        }
        match n {
            "strategy.long" => return Some((Node::Const(ConstVal::Lit(1.0)), Ty::Num)),
            "strategy.short" => return Some((Node::Const(ConstVal::Lit(-1.0)), Ty::Num)),
            _ => {}
        }
        if let Some(c) = builtins::color_value(n) {
            return Some((Node::Const(ConstVal::Lit(f64::from(c))), Ty::Color));
        }
        if builtins::func(n).is_some() {
            self.err(span, format!("`{n}` is a function: call it with ( )"));
        } else {
            self.unknown(n, span);
        }
        None
    }

    fn call(&mut self, name: &str, args: &[Arg], span: Span) -> Option<(Node, Ty)> {
        let Some(f) = builtins::func(name) else {
            let hint = closest(name, builtins::FUNCS.iter().map(|f| f.name));
            self.err(span, format!("unknown function `{name}`{hint}"));
            return None;
        };
        if f.ret == Ty::Void {
            self.err(
                span,
                format!("{name}(…) is a statement on its own line, not a value"),
            );
            return None;
        }
        if name.starts_with("input.") {
            self.err(
                span,
                "inputs are declared with `let name = input.…(…)` at the top level",
            );
            return None;
        }
        let bound = self.bind_args(f, args, span)?;
        if let Some(kind) = ta_kind(name) {
            if self.conditional > 0 {
                self.warnings.push(Diagnostic::warning(
                    span,
                    format!("{name} inside a condition only updates on bars where that branch runs; compute it with `let` first"),
                ));
            }
            // Lengths (when the function has them) must be known before the run.
            let mut lengths = Vec::new();
            let mut nodes = Vec::new();
            for (p, a) in f.params.iter().zip(&bound) {
                let Some(a) = a else { continue };
                if p.constant {
                    if let Some(cv) = self.const_of(a) {
                        if let ConstVal::Lit(v) = cv
                            && (v < 1.0 || v.fract() != 0.0)
                        {
                            self.err(a.span, "length is a whole number ≥ 1");
                        }
                        lengths.push(cv);
                    } else {
                        self.err(
                            a.span,
                            "length must be fixed: a number, a `let` number, or an input",
                        );
                        return None;
                    }
                } else {
                    let (n, ty) = self.expr(a)?;
                    if !ty.fits(p.ty) {
                        self.err(
                            a.span,
                            format!(
                                "{name}: `{}` needs a {}, not a {}",
                                p.name,
                                p.ty.name(),
                                ty.name()
                            ),
                        );
                    }
                    nodes.push(n);
                }
            }
            if self.ta.len() >= MAX_TA_CALLS {
                self.err(
                    span,
                    format!("at most {MAX_TA_CALLS} ta.* calls per script"),
                );
                return None;
            }
            let lit1 = ConstVal::Lit(1.0);
            self.ta.push(TaSpec {
                kind,
                length: lengths.first().copied().unwrap_or(lit1),
                length2: lengths.get(1).copied().unwrap_or(lit1),
            });
            return Some((Node::Ta(self.ta.len() - 1, nodes), f.ret));
        }
        let mut nodes = Vec::new();
        for (p, a) in f.params.iter().zip(&bound) {
            match a {
                Some(a) => {
                    let (n, ty) = self.expr(a)?;
                    if !ty.fits(p.ty) {
                        self.err(
                            a.span,
                            format!(
                                "{name}: `{}` needs a {}, not a {}",
                                p.name,
                                p.ty.name(),
                                ty.name()
                            ),
                        );
                    }
                    nodes.push(n);
                }
                None => nodes.push(Node::Na),
            }
        }
        let m = match name {
            "math.abs" => MathFn::Abs,
            "math.max" => MathFn::Max,
            "math.min" => MathFn::Min,
            "math.sqrt" => MathFn::Sqrt,
            "math.log" => MathFn::Log,
            "math.exp" => MathFn::Exp,
            "math.pow" => MathFn::Pow,
            "math.round" => MathFn::Round,
            "math.floor" => MathFn::Floor,
            "math.ceil" => MathFn::Ceil,
            "math.sign" => MathFn::Sign,
            "is_na" => MathFn::IsNa,
            "nz" => MathFn::Nz,
            "color.rgb" => MathFn::Rgb,
            _ => {
                self.err(span, format!("`{name}` can't be used here"));
                return None;
            }
        };
        Some((Node::Math(m, nodes), f.ret))
    }
}

fn series_of(n: &str) -> Option<Series> {
    Some(match n {
        "open" => Series::Open,
        "high" => Series::High,
        "low" => Series::Low,
        "close" => Series::Close,
        "volume" => Series::Volume,
        "time" => Series::Time,
        "bar_index" => Series::BarIndex,
        "last_bar_index" => Series::LastBarIndex,
        "hl2" => Series::Hl2,
        "hlc3" => Series::Hlc3,
        "ohlc4" => Series::Ohlc4,
        _ => return None,
    })
}

fn ta_kind(n: &str) -> Option<TaKind> {
    Some(match n {
        "ta.sma" => TaKind::Sma,
        "ta.ema" => TaKind::Ema,
        "ta.wma" => TaKind::Wma,
        "ta.rma" => TaKind::Rma,
        "ta.rsi" => TaKind::Rsi,
        "ta.stdev" => TaKind::Stdev,
        "ta.highest" => TaKind::Highest,
        "ta.lowest" => TaKind::Lowest,
        "ta.change" => TaKind::Change,
        "ta.roc" => TaKind::Roc,
        "ta.tr" => TaKind::Tr,
        "ta.atr" => TaKind::Atr,
        "ta.cum" => TaKind::Cum,
        "ta.crossover" => TaKind::Crossover,
        "ta.crossunder" => TaKind::Crossunder,
        "ta.cross" => TaKind::Cross,
        "ta.pivothigh" => TaKind::PivotHigh,
        "ta.pivotlow" => TaKind::PivotLow,
        "ta.highestbars" => TaKind::HighestBars,
        "ta.lowestbars" => TaKind::LowestBars,
        _ => return None,
    })
}

/// Constant-folds literal arithmetic (enough for `-1`, `2 * 3`) for compile-time checks.
fn fold(n: &Node) -> Option<f64> {
    match n {
        Node::Const(ConstVal::Lit(v)) => Some(*v),
        Node::Neg(a) => fold(a).map(|v| -v),
        Node::Bin(op, a, b) => {
            let (x, y) = (fold(a)?, fold(b)?);
            Some(match op {
                BinOp::Add => x + y,
                BinOp::Sub => x - y,
                BinOp::Mul => x * y,
                BinOp::Div => x / y,
                _ => return None,
            })
        }
        _ => None,
    }
}
