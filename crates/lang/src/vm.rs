//! Bar-by-bar interpreter. Every slot keeps its full history; `let` slots start each bar
//! as na, `var` slots carry the previous bar's value. No loops exist in the language, so
//! a run is O(bars × script size) and always terminates.

use crate::ast::BinOp;
use std::collections::VecDeque;

use serde::Serialize;

use crate::compile::{
    Compiled, ConstVal, Draw, Extend, HlineInfo, LabelPosition, LineStyle, MathFn, Node, Op,
    Series, TaKind,
};
use crate::strategy::{Backtest, Broker, Order};
use crate::ta::TaState;

#[derive(Debug, Clone, Copy)]
pub struct Bars<'a> {
    pub time: &'a [f64],
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
}

#[derive(Debug, Clone, PartialEq)]
pub struct PlotOut {
    pub values: Vec<f64>,
    /// Per-bar packed RGBA (NaN = default color) when the plot's color varies.
    pub colors: Option<Vec<f64>>,
}

/// Script drawings kept per kind: the newest ones win.
pub const MAX_DRAWINGS: usize = 500;

/// x values are bar indices (fractional or beyond the last bar allowed); colors are packed
/// RGBA (NaN = the chart's default).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LineOut {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub color: f64,
    pub width: f64,
    pub style: LineStyle,
    pub extend: Extend,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LabelOut {
    pub x: f64,
    pub y: f64,
    pub text: String,
    pub color: f64,
    pub position: LabelPosition,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BoxOut {
    pub x1: f64,
    pub top: f64,
    pub x2: f64,
    pub bottom: f64,
    pub color: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Drawings {
    pub lines: VecDeque<LineOut>,
    pub labels: VecDeque<LabelOut>,
    pub boxes: VecDeque<BoxOut>,
}

impl Drawings {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.lines.is_empty() && self.labels.is_empty() && self.boxes.is_empty()
    }
}

fn keep<T>(q: &mut VecDeque<T>, item: T) {
    if q.len() == MAX_DRAWINGS {
        q.pop_front();
    }
    q.push_back(item);
}

#[derive(Debug, Clone, PartialEq)]
pub struct Output {
    pub plots: Vec<PlotOut>,
    pub hlines: Vec<HlineInfo>,
    pub backtest: Option<Backtest>,
    /// Per alert condition: the bar indices where it was true.
    pub alerts: Vec<Vec<usize>>,
    pub drawings: Drawings,
}

/// Input values with defaults filled in, clamped to their ranges (ints rounded).
#[must_use]
pub fn resolve_inputs(c: &Compiled, given: &[f64]) -> Vec<f64> {
    c.meta
        .inputs
        .iter()
        .enumerate()
        .map(|(i, info)| {
            let mut v = given
                .get(i)
                .copied()
                .filter(|v| v.is_finite())
                .unwrap_or(info.default);
            if let Some(min) = info.min {
                v = v.max(min);
            }
            if let Some(max) = info.max {
                v = v.min(max);
            }
            match info.kind {
                "int" => v.round(),
                "bool" => f64::from(u8::from(v != 0.0)),
                _ => v,
            }
        })
        .collect()
}

/// Bars a script needs before its newest values stop depending on where history starts:
/// windows need their length, recursive averages (EMA, RSI…) several times that to forget
/// their seed. `ta.cum` and `bar_index` always depend on it.
#[must_use]
pub fn warmup_bars(c: &Compiled, given_inputs: &[f64]) -> usize {
    let inputs = resolve_inputs(c, given_inputs);
    let konst = |cv: ConstVal| match cv {
        ConstVal::Lit(v) => v,
        ConstVal::Input(i) => inputs.get(i).copied().unwrap_or(1.0),
    };
    let mut w = Warmup {
        c,
        konst: &konst,
        slots: vec![0.0; c.slots],
        most: 0.0,
    };
    w.ops(&c.ops);
    // The bar itself, and the one before it for crossings.
    let most = if w.most > 0.0 { w.most + 2.0 } else { 0.0 };
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let bars = most.min(8.0 * crate::ta::MAX_LENGTH as f64) as usize;
    bars
}

/// History each value reaches back over: windows and offsets add up along a chain.
struct Warmup<'a> {
    c: &'a Compiled,
    konst: &'a dyn Fn(ConstVal) -> f64,
    slots: Vec<f64>,
    most: f64,
}

impl Warmup<'_> {
    fn ops(&mut self, ops: &[Op]) {
        for op in ops {
            match op {
                Op::Set(s, n) | Op::Init(s, n) => {
                    let v = self.node(n);
                    self.slots[*s] = self.slots[*s].max(v);
                }
                Op::If(c, a, b) => {
                    self.node(c);
                    self.ops(a);
                    self.ops(b);
                }
                Op::Alert { cond: n, .. }
                | Op::Plot { value: n, .. }
                | Op::Entry { direction: n, .. } => {
                    self.node(n);
                }
                Op::Close { .. } | Op::CloseAll | Op::Draw(_) => {}
            }
        }
    }

    fn node(&mut self, n: &Node) -> f64 {
        let offset = |w: &Self, o: &Node| match o {
            Node::Const(v) => (w.konst)(*v).max(0.0),
            _ => 500.0, // computed offset: unknown until the run
        };
        let v = match n {
            Node::Const(_) | Node::Na | Node::Series(_) => 0.0,
            Node::Slot(s) => self.slots[*s],
            Node::SeriesAt(_, o) => offset(self, o) + self.node(o),
            Node::SlotAt(s, o) => self.slots[*s] + offset(self, o) + self.node(o),
            Node::Neg(a) | Node::Not(a) => self.node(a),
            Node::Bin(_, a, b) => self.node(a).max(self.node(b)),
            Node::Ternary(a, b, c) => self.node(a).max(self.node(b)).max(self.node(c)),
            Node::Math(_, args) => args.iter().fold(0.0, |m: f64, a| m.max(self.node(a))),
            Node::Ta(i, args) => {
                let t = self.c.ta[*i];
                let length = (self.konst)(t.length).max(1.0) + (self.konst)(t.length2).max(1.0);
                let own = match t.kind {
                    TaKind::Ema | TaKind::Rma | TaKind::Rsi | TaKind::Atr => 8.0 * length,
                    _ => length,
                };
                own + args.iter().fold(0.0, |m: f64, a| m.max(self.node(a)))
            }
        };
        self.most = self.most.max(v);
        v
    }
}

pub fn run(c: &Compiled, given_inputs: &[f64], bars: Bars<'_>) -> Output {
    let n = bars.close.len();
    let inputs = resolve_inputs(c, given_inputs);
    let konst = |cv: ConstVal| match cv {
        ConstVal::Lit(v) => v,
        ConstVal::Input(i) => inputs.get(i).copied().unwrap_or(f64::NAN),
    };
    let mut vm = Vm {
        bars,
        inputs: &inputs,
        i: 0,
        hist: vec![vec![f64::NAN; n]; c.slots],
        initialized: vec![false; c.slots],
        is_var: var_slots(&c.ops, c.slots),
        ta: c
            .ta
            .iter()
            .map(|s| TaState::new(s.kind, konst(s.length), konst(s.length2)))
            .collect(),
        plots: c
            .meta
            .plots
            .iter()
            .map(|_| PlotOut {
                values: vec![f64::NAN; n],
                colors: None,
            })
            .collect(),
        broker: c.meta.strategy.clone().map(Broker::new),
        alerts: vec![Vec::new(); c.meta.alerts.len()],
        drawings: Drawings::default(),
    };
    for i in 0..n {
        vm.i = i;
        if let Some(b) = vm.broker.as_mut() {
            b.on_bar_open(bars.open[i], bars.time[i]);
        }
        for s in 0..c.slots {
            vm.hist[s][i] = if vm.is_var[s] && i > 0 {
                vm.hist[s][i - 1]
            } else {
                f64::NAN
            };
        }
        vm.exec(&c.ops);
        if let Some(b) = vm.broker.as_mut() {
            b.mark(bars.close[i], bars.time[i]);
        }
    }
    let hlines = c
        .meta
        .hlines
        .iter()
        .map(|h| HlineInfo {
            price: h.price_const.map_or(h.price, konst),
            ..h.clone()
        })
        .collect();
    let backtest = vm.broker.take().map(|b| {
        let last = n.saturating_sub(1);
        b.finish(
            bars.close.get(last).copied().unwrap_or(f64::NAN),
            bars.time.get(last).copied().unwrap_or(0.0),
            bars.close.first().copied().unwrap_or(f64::NAN),
        )
    });
    Output {
        plots: vm.plots,
        hlines,
        backtest,
        alerts: vm.alerts,
        drawings: vm.drawings,
    }
}

fn var_slots(ops: &[Op], slots: usize) -> Vec<bool> {
    fn walk(ops: &[Op], out: &mut [bool]) {
        for op in ops {
            match op {
                Op::Init(s, _) => out[*s] = true,
                Op::If(_, a, b) => {
                    walk(a, out);
                    walk(b, out);
                }
                _ => {}
            }
        }
    }
    let mut out = vec![false; slots];
    walk(ops, &mut out);
    out
}

struct Vm<'a> {
    bars: Bars<'a>,
    inputs: &'a [f64],
    i: usize,
    hist: Vec<Vec<f64>>,
    initialized: Vec<bool>,
    is_var: Vec<bool>,
    ta: Vec<TaState>,
    plots: Vec<PlotOut>,
    broker: Option<Broker>,
    alerts: Vec<Vec<usize>>,
    drawings: Drawings,
}

fn truthy(v: f64) -> bool {
    v != 0.0 && !v.is_nan()
}

fn clean(v: f64) -> f64 {
    if v.is_finite() { v } else { f64::NAN }
}

impl Vm<'_> {
    fn exec(&mut self, ops: &[Op]) {
        for op in ops {
            match op {
                Op::Set(s, node) => {
                    let v = self.eval(node);
                    self.hist[*s][self.i] = v;
                }
                Op::Init(s, node) => {
                    if !self.initialized[*s] {
                        let v = self.eval(node);
                        self.hist[*s][self.i] = v;
                        self.initialized[*s] = true;
                    }
                }
                Op::If(c, a, b) => {
                    if truthy(self.eval(c)) {
                        self.exec(a);
                    } else {
                        self.exec(b);
                    }
                }
                Op::Plot { plot, value, color } => {
                    let v = clean(self.eval(value));
                    let col = color.as_ref().map(|n| self.eval(n));
                    let (i, n) = (self.i, self.bars.close.len());
                    let p = &mut self.plots[*plot];
                    p.values[i] = v;
                    if let Some(c) = col {
                        p.colors.get_or_insert_with(|| vec![f64::NAN; n])[i] = c;
                    }
                }
                Op::Entry { id, direction } => {
                    let d = self.eval(direction);
                    if let Some(b) = self.broker.as_mut() {
                        if d > 0.0 {
                            b.submit(Order::Entry {
                                id: id.clone(),
                                long: true,
                            });
                        } else if d < 0.0 {
                            b.submit(Order::Entry {
                                id: id.clone(),
                                long: false,
                            });
                        }
                    }
                }
                Op::Close { id } => {
                    if let Some(b) = self.broker.as_mut() {
                        b.submit(Order::Close { id: id.clone() });
                    }
                }
                Op::Alert { index, cond } => {
                    if truthy(self.eval(cond)) {
                        self.alerts[*index].push(self.i);
                    }
                }
                Op::Draw(d) => self.draw(d),
                Op::CloseAll => {
                    if let Some(b) = self.broker.as_mut() {
                        b.submit(Order::CloseAll);
                    }
                }
            }
        }
    }

    fn color_of(&mut self, c: Option<&Node>) -> f64 {
        c.map_or(f64::NAN, |n| self.eval(n))
    }

    /// Records a drawing; one with an na coordinate is skipped.
    fn draw(&mut self, d: &Draw) {
        match d {
            Draw::Line {
                pts,
                color: c,
                width,
                style,
                extend,
            } => {
                let [x1, y1, x2, y2] = [0, 1, 2, 3].map(|k| clean(self.eval(&pts[k])));
                let color = self.color_of(c.as_ref());
                if [x1, y1, x2, y2].iter().any(|v| v.is_nan()) {
                    return;
                }
                keep(
                    &mut self.drawings.lines,
                    LineOut {
                        x1,
                        y1,
                        x2,
                        y2,
                        color,
                        width: *width,
                        style: *style,
                        extend: *extend,
                    },
                );
            }
            Draw::Label {
                x,
                y,
                text,
                color: c,
                position,
            } => {
                let (x, y) = (clean(self.eval(x)), clean(self.eval(y)));
                let color = self.color_of(c.as_ref());
                if x.is_nan() || y.is_nan() {
                    return;
                }
                keep(
                    &mut self.drawings.labels,
                    LabelOut {
                        x,
                        y,
                        text: text.clone(),
                        color,
                        position: *position,
                    },
                );
            }
            Draw::Box { pts, color: c } => {
                let [x1, top, x2, bottom] = [0, 1, 2, 3].map(|k| clean(self.eval(&pts[k])));
                let color = self.color_of(c.as_ref());
                if [x1, top, x2, bottom].iter().any(|v| v.is_nan()) {
                    return;
                }
                keep(
                    &mut self.drawings.boxes,
                    BoxOut {
                        x1,
                        top,
                        x2,
                        bottom,
                        color,
                    },
                );
            }
        }
    }

    fn series(&self, s: Series, i: usize) -> f64 {
        let b = &self.bars;
        match s {
            Series::Open => b.open[i],
            Series::High => b.high[i],
            Series::Low => b.low[i],
            Series::Close => b.close[i],
            Series::Volume => b.volume[i],
            Series::Time => b.time[i],
            #[allow(clippy::cast_precision_loss)]
            Series::BarIndex => i as f64,
            #[allow(clippy::cast_precision_loss)]
            Series::LastBarIndex => b.close.len().saturating_sub(1) as f64,
            Series::Hl2 => f64::midpoint(b.high[i], b.low[i]),
            Series::Hlc3 => (b.high[i] + b.low[i] + b.close[i]) / 3.0,
            Series::Ohlc4 => (b.open[i] + b.high[i] + b.low[i] + b.close[i]) / 4.0,
        }
    }

    /// Bar index `offset` bars ago, if it exists.
    fn back(&mut self, offset: &Node) -> Option<usize> {
        let k = self.eval(offset);
        if !k.is_finite() || k < 0.0 {
            return None;
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let k = k.round() as usize;
        self.i.checked_sub(k)
    }

    fn eval(&mut self, node: &Node) -> f64 {
        match node {
            Node::Const(ConstVal::Lit(v)) => *v,
            Node::Const(ConstVal::Input(i)) => self.inputs.get(*i).copied().unwrap_or(f64::NAN),
            Node::Na => f64::NAN,
            Node::Series(s) => self.series(*s, self.i),
            Node::SeriesAt(s, off) => self.back(off).map_or(f64::NAN, |j| self.series(*s, j)),
            Node::Slot(s) => self.hist[*s][self.i],
            Node::SlotAt(s, off) => self.back(off).map_or(f64::NAN, |j| self.hist[*s][j]),
            Node::Neg(a) => -self.eval(a),
            Node::Not(a) => f64::from(u8::from(!truthy(self.eval(a)))),
            Node::Bin(op, a, b) => match op {
                BinOp::And => {
                    let (l, r) = (truthy(self.eval(a)), truthy(self.eval(b)));
                    f64::from(u8::from(l && r))
                }
                BinOp::Or => {
                    let (l, r) = (truthy(self.eval(a)), truthy(self.eval(b)));
                    f64::from(u8::from(l || r))
                }
                _ => {
                    let (x, y) = (self.eval(a), self.eval(b));
                    let bool = |v: bool| f64::from(u8::from(v));
                    match op {
                        // Never infinite: one would stay in every average that saw it.
                        BinOp::Add => clean(x + y),
                        BinOp::Sub => clean(x - y),
                        BinOp::Mul => clean(x * y),
                        BinOp::Div => {
                            if y == 0.0 {
                                f64::NAN
                            } else {
                                clean(x / y)
                            }
                        }
                        BinOp::Rem => {
                            if y == 0.0 {
                                f64::NAN
                            } else {
                                x % y
                            }
                        }
                        BinOp::Lt => bool(x < y),
                        BinOp::Le => bool(x <= y),
                        BinOp::Gt => bool(x > y),
                        BinOp::Ge => bool(x >= y),
                        // Exact equality is the language's `==` (as in every chart scripting
                        // language); na == na is false, like any comparison with na.
                        #[allow(clippy::float_cmp)]
                        BinOp::Eq => bool(x == y),
                        #[allow(clippy::float_cmp)]
                        BinOp::Ne => bool(x != y && !x.is_nan() && !y.is_nan()),
                        BinOp::And | BinOp::Or => unreachable!(),
                    }
                }
            },
            Node::Ternary(c, a, b) => {
                if truthy(self.eval(c)) {
                    self.eval(a)
                } else {
                    self.eval(b)
                }
            }
            Node::Math(f, args) => {
                let v: Vec<f64> = args.iter().map(|a| self.eval(a)).collect();
                let a0 = v.first().copied().unwrap_or(f64::NAN);
                let a1 = v.get(1).copied().unwrap_or(f64::NAN);
                clean(match f {
                    MathFn::Abs => a0.abs(),
                    MathFn::Max if a0.is_nan() || a1.is_nan() => f64::NAN,
                    MathFn::Max => a0.max(a1),
                    MathFn::Min if a0.is_nan() || a1.is_nan() => f64::NAN,
                    MathFn::Min => a0.min(a1),
                    MathFn::Sqrt => a0.sqrt(),
                    MathFn::Log => a0.ln(),
                    MathFn::Exp => a0.exp(),
                    MathFn::Pow => a0.powf(a1),
                    MathFn::Round => a0.round(),
                    MathFn::Floor => a0.floor(),
                    MathFn::Ceil => a0.ceil(),
                    MathFn::Sign => {
                        if a0.is_nan() {
                            f64::NAN
                        } else if a0 == 0.0 {
                            0.0
                        } else {
                            a0.signum()
                        }
                    }
                    MathFn::IsNa => f64::from(u8::from(a0.is_nan())),
                    MathFn::Nz => {
                        if a0.is_nan() {
                            if a1.is_nan() { 0.0 } else { a1 }
                        } else {
                            a0
                        }
                    }
                    MathFn::Rgb => {
                        let ch = |x: f64| -> u32 {
                            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                            let c = x.clamp(0.0, 255.0).round() as u32;
                            c
                        };
                        let alpha = v.get(3).copied().filter(|a| !a.is_nan()).unwrap_or(1.0);
                        let packed = (ch(a0) << 24)
                            | (ch(a1) << 16)
                            | (ch(v.get(2).copied().unwrap_or(0.0)) << 8)
                            | ch(alpha * 255.0);
                        f64::from(packed)
                    }
                })
            }
            Node::Ta(state, args) => {
                let vals: Vec<f64> = args.iter().map(|a| self.eval(a)).collect();
                let i = self.i;
                let hlc = (self.bars.high[i], self.bars.low[i], self.bars.close[i]);
                self.ta[*state].next(&vals, hlc)
            }
        }
    }
}
