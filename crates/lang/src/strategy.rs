//! Backtester: market orders placed on a bar fill at the next bar's open; one net
//! position; an entry in the other direction reverses; equity is marked to the close.

use serde::Serialize;

use crate::compile::StrategyConfig;

#[derive(Debug, Clone, PartialEq)]
pub enum Order {
    Entry { id: String, long: bool },
    Close { id: String },
    CloseAll,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trade {
    pub id: String,
    pub direction: &'static str,
    pub entry_time: f64,
    pub entry_price: f64,
    pub exit_time: Option<f64>,
    pub exit_price: Option<f64>,
    pub qty: f64,
    /// Net of commission; for an open trade, unrealized at the last close.
    pub pnl: f64,
    pub pnl_percent: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub net_profit: f64,
    pub net_profit_percent: f64,
    pub closed_trades: usize,
    pub win_rate: Option<f64>,
    /// Gross profit / gross loss; None when there are no losing trades.
    pub profit_factor: Option<f64>,
    pub max_drawdown: f64,
    pub max_drawdown_percent: f64,
    pub avg_trade: Option<f64>,
    pub buy_and_hold_percent: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backtest {
    pub trades: Vec<Trade>,
    #[serde(skip)]
    pub equity: Vec<f64>,
    pub metrics: Metrics,
}

struct Position {
    id: String,
    long: bool,
    qty: f64,
    entry_price: f64,
    entry_time: f64,
    entry_fee: f64,
}

pub struct Broker {
    cfg: StrategyConfig,
    cash: f64,
    pos: Option<Position>,
    pending: Vec<Order>,
    pub trades: Vec<Trade>,
    pub equity: Vec<f64>,
}

impl Broker {
    #[must_use]
    pub fn new(cfg: StrategyConfig) -> Self {
        Self {
            cash: cfg.initial_capital,
            cfg,
            pos: None,
            pending: Vec::new(),
            trades: Vec::new(),
            equity: Vec::new(),
        }
    }

    pub fn submit(&mut self, o: Order) {
        self.pending.push(o);
    }

    fn fee(&self, notional: f64) -> f64 {
        notional.abs() * self.cfg.commission_percent / 100.0
    }

    fn close_position(&mut self, price: f64, time: f64) {
        let Some(p) = self.pos.take() else { return };
        let sign = if p.long { 1.0 } else { -1.0 };
        let exit_fee = self.fee(p.qty * price);
        let gross = sign * (price - p.entry_price) * p.qty;
        self.cash += p.qty * p.entry_price + gross - exit_fee;
        let pnl = gross - p.entry_fee - exit_fee;
        self.trades.push(Trade {
            id: p.id,
            direction: if p.long { "long" } else { "short" },
            entry_time: p.entry_time,
            entry_price: p.entry_price,
            exit_time: Some(time),
            exit_price: Some(price),
            qty: p.qty,
            pnl,
            pnl_percent: 100.0 * pnl / (p.qty * p.entry_price),
        });
    }

    /// Fills orders placed on the previous bar at this bar's open.
    pub fn on_bar_open(&mut self, open: f64, time: f64) {
        if open.is_nan() || open <= 0.0 {
            return;
        }
        for o in std::mem::take(&mut self.pending) {
            match o {
                Order::CloseAll => self.close_position(open, time),
                Order::Close { id } => {
                    if self.pos.as_ref().is_some_and(|p| p.id == id) {
                        self.close_position(open, time);
                    }
                }
                Order::Entry { id, long } => {
                    if self.pos.as_ref().is_some_and(|p| p.long == long) {
                        continue; // already in that direction (no pyramiding)
                    }
                    self.close_position(open, time);
                    let budget = self.cash * self.cfg.qty_percent / 100.0;
                    // Size so that position + entry commission fit the budget.
                    let qty = budget / (open * (1.0 + self.cfg.commission_percent / 100.0));
                    if qty <= 0.0 {
                        continue;
                    }
                    let entry_fee = self.fee(qty * open);
                    self.cash -= qty * open + entry_fee;
                    self.pos = Some(Position {
                        id,
                        long,
                        qty,
                        entry_price: open,
                        entry_time: time,
                        entry_fee,
                    });
                }
            }
        }
    }

    pub fn mark(&mut self, close: f64, time: f64) {
        let value = self.pos.as_ref().map_or(0.0, |p| {
            let sign = if p.long { 1.0 } else { -1.0 };
            p.qty * p.entry_price + sign * (close - p.entry_price) * p.qty
        });
        let equity = self.cash + value;
        // A short that lost everything is closed out: without this the loss could recover
        // on money the account no longer has. Nothing is left to open another position.
        if equity <= 0.0 && self.pos.is_some() && close > 0.0 {
            self.close_position(close, time);
        }
        self.equity.push(equity);
    }

    #[must_use]
    pub fn finish(mut self, last_close: f64, last_time: f64, first_close: f64) -> Backtest {
        let _ = last_time;
        // Report an open position as a trade without an exit (unrealized P&L).
        if let Some(p) = &self.pos {
            let sign = if p.long { 1.0 } else { -1.0 };
            let pnl = sign * (last_close - p.entry_price) * p.qty - p.entry_fee;
            self.trades.push(Trade {
                id: p.id.clone(),
                direction: if p.long { "long" } else { "short" },
                entry_time: p.entry_time,
                entry_price: p.entry_price,
                exit_time: None,
                exit_price: None,
                qty: p.qty,
                pnl,
                pnl_percent: 100.0 * pnl / (p.qty * p.entry_price),
            });
        }
        let initial = self.cfg.initial_capital;
        let end = self.equity.last().copied().unwrap_or(initial);
        let closed: Vec<&Trade> = self
            .trades
            .iter()
            .filter(|t| t.exit_time.is_some())
            .collect();
        let wins = closed.iter().filter(|t| t.pnl > 0.0).count();
        let gross_win: f64 = closed.iter().filter(|t| t.pnl > 0.0).map(|t| t.pnl).sum();
        let gross_loss: f64 = closed.iter().filter(|t| t.pnl < 0.0).map(|t| -t.pnl).sum();
        let (mut peak, mut max_dd, mut max_dd_pct) = (initial, 0.0f64, 0.0f64);
        for &e in &self.equity {
            peak = peak.max(e);
            max_dd = max_dd.max(peak - e);
            if peak > 0.0 {
                max_dd_pct = max_dd_pct.max(100.0 * (peak - e) / peak);
            }
        }
        let n = closed.len();
        let metrics = Metrics {
            net_profit: end - initial,
            net_profit_percent: 100.0 * (end - initial) / initial,
            closed_trades: n,
            win_rate: (n > 0).then(|| 100.0 * wins as f64 / n as f64),
            profit_factor: (gross_loss > 0.0).then(|| gross_win / gross_loss),
            max_drawdown: max_dd,
            max_drawdown_percent: max_dd_pct,
            avg_trade: (n > 0).then(|| closed.iter().map(|t| t.pnl).sum::<f64>() / n as f64),
            buy_and_hold_percent: if first_close > 0.0 {
                100.0 * (last_close - first_close) / first_close
            } else {
                0.0
            },
        };
        Backtest {
            trades: self.trades,
            equity: self.equity,
            metrics,
        }
    }
}
