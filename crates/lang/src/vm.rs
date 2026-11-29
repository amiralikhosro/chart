//! Bar-by-bar interpreter. Every slot keeps its full history; `let` slots start each bar
//! as na, `var` slots carry the previous bar's value. No loops exist in the language, so
//! a run is O(bars × script size) and always terminates.

use crate::ast::BinOp;
use crate::compile::{Compiled, ConstVal, HlineInfo, MathFn, Node, Op, Series};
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

#[derive(Debug, Clone, PartialEq)]
pub struct Output {
    pub plots: Vec<PlotOut>,
    pub hlines: Vec<HlineInfo>,
    pub backtest: Option<Backtest>,
    /// Per alert condition: the bar indices where it was true.
    pub alerts: Vec<Vec<usize>>,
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
            .map(|s| TaState::new(s.kind, konst(s.length)))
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
            b.mark(bars.close[i]);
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
                Op::CloseAll => {
                    if let Some(b) = self.broker.as_mut() {
                        b.submit(Order::CloseAll);
                    }
                }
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
                    let l = truthy(self.eval(a));
                    f64::from(u8::from(l && truthy(self.eval(b))))
                }
                BinOp::Or => {
                    let l = truthy(self.eval(a));
                    f64::from(u8::from(l || truthy(self.eval(b))))
                }
                _ => {
                    let (x, y) = (self.eval(a), self.eval(b));
                    let bool = |v: bool| f64::from(u8::from(v));
                    match op {
                        BinOp::Add => x + y,
                        BinOp::Sub => x - y,
                        BinOp::Mul => x * y,
                        BinOp::Div => {
                            if y == 0.0 {
                                f64::NAN
                            } else {
                                x / y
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
                match f {
                    MathFn::Abs => a0.abs(),
                    MathFn::Max => a0.max(a1),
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
                }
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
