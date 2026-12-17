//! Order execution in Postgres (runtime SQL). One transaction per fill: the order row is
//! locked and must still be open (idempotent), then the account and position are locked
//! and updated together with the fill record, bracket children and OCO cancellations.

use anyhow::Result;
use serde::Serialize;
use sqlx::{PgPool, Postgres, Row, Transaction};

use crate::engine::{Kind, Order, Side};
use crate::ledger::{self, DUST, Position};

const OPEN_ORDERS: &str = "SELECT o.id::text, o.account_id::text, o.ticker, o.side::text AS side, \
     o.type::text AS type, coalesce(o.limit_price, o.stop_price, 0) AS price \
     FROM paper_order o WHERE o.status = 'open'";

/// When one update reaches both sides of a bracket, which came first is unknown: the stop is
/// taken, the worse of the two. The rest in the order they were placed.
const ORDER_BY: &str = "ORDER BY (o.type = 'stop') DESC, o.created_at, o.id";

fn to_order(r: &sqlx::postgres::PgRow) -> Option<Order> {
    Some(Order {
        id: r.get("id"),
        account_id: r.get("account_id"),
        ticker: r.get("ticker"),
        side: match r.get::<&str, _>("side") {
            "buy" => Side::Buy,
            "sell" => Side::Sell,
            _ => return None,
        },
        kind: match r.get::<&str, _>("type") {
            "market" => Kind::Market,
            "limit" => Kind::Limit,
            "stop" => Kind::Stop,
            _ => return None,
        },
        price: r.get("price"),
    })
}

/// Open orders of every account, grouped by account.
pub async fn load_all(pool: &PgPool) -> Result<Vec<(String, Vec<Order>)>> {
    let sql = format!("{OPEN_ORDERS} {ORDER_BY}");
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?;
    let mut by: std::collections::HashMap<String, Vec<Order>> = std::collections::HashMap::new();
    for o in rows.iter().filter_map(to_order) {
        by.entry(o.account_id.clone()).or_default().push(o);
    }
    Ok(by.into_iter().collect())
}

pub async fn load_account(pool: &PgPool, account_id: &str) -> Result<Vec<Order>> {
    let sql = format!("{OPEN_ORDERS} AND o.account_id = $1::uuid {ORDER_BY}");
    Ok(sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(account_id)
        .fetch_all(pool)
        .await?
        .iter()
        .filter_map(to_order)
        .collect())
}

/// Order summary as sent to the browser (`PaperEvent.order` in @repo/types).
#[derive(Debug, Clone, Serialize)]
pub struct OrderRef {
    pub id: String,
    pub ticker: String,
    pub side: &'static str,
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub qty: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FillMsg {
    pub id: String,
    pub order_id: String,
    pub ticker: String,
    pub side: &'static str,
    pub qty: f64,
    pub price: f64,
    pub fee: f64,
    pub realized_pnl: f64,
    pub created_at: String,
}

/// `PaperEvent` in @repo/types.
#[derive(Debug, Clone, Serialize)]
pub struct Event {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub order: OrderRef,
    pub fill: Option<FillMsg>,
    pub reason: Option<String>,
}

pub struct Outcome {
    pub user_id: String,
    pub account_id: String,
    pub event: Event,
}

struct Locked {
    account_id: String,
    user_id: String,
    ticker: String,
    side: Side,
    kind: &'static str,
    qty: f64,
    reduce_only: bool,
    take_profit: Option<f64>,
    stop_loss: Option<f64>,
    oco_group: Option<String>,
}

/// Trouble that passes (connection lost, server restarting, deadlock), not a refused statement.
#[must_use]
pub fn transient(e: &anyhow::Error) -> bool {
    match e.downcast_ref::<sqlx::Error>() {
        Some(sqlx::Error::Database(d)) => d.code().is_some_and(|c| {
            ["08", "40", "53", "57"]
                .iter()
                .any(|class| c.starts_with(class))
        }),
        Some(
            sqlx::Error::Io(_)
            | sqlx::Error::Tls(_)
            | sqlx::Error::PoolTimedOut
            | sqlx::Error::PoolClosed
            | sqlx::Error::Protocol(_)
            | sqlx::Error::WorkerCrashed,
        ) => true,
        _ => false,
    }
}

const fn side_str(s: Side) -> &'static str {
    match s {
        Side::Buy => "buy",
        Side::Sell => "sell",
    }
}

async fn finish(
    tx: &mut Transaction<'_, Postgres>,
    order_id: &str,
    status: &str,
    reason: &str,
) -> Result<()> {
    sqlx::query(
        "UPDATE paper_order SET status = $2::paper_order_status, reason = $3, updated_at = now()
         WHERE id = $1::uuid",
    )
    .bind(order_id)
    .bind(status)
    .bind(reason)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Executes `order` at `price`. `None` when it is no longer open (cancelled or filled by a
/// concurrent pass) or its limit/stop price changed since it was triggered.
#[allow(clippy::too_many_lines)] // one transaction, read top to bottom
pub async fn fill(pool: &PgPool, order: &Order, price: f64) -> Result<Option<Outcome>> {
    let order_id = order.id.as_str();
    let mut tx = pool.begin().await?;
    let Some(r) = sqlx::query(
        "SELECT o.account_id::text, a.user_id, o.ticker, o.side::text AS side, o.type::text AS type,
                o.qty, o.reduce_only, o.take_profit, o.stop_loss, o.oco_group::text AS oco_group
         FROM paper_order o JOIN paper_account a ON a.id = o.account_id
         WHERE o.id = $1::uuid AND o.status = 'open'
           AND coalesce(o.limit_price, o.stop_price, 0) = $2
         FOR UPDATE OF o, a",
    )
    .bind(order_id)
    .bind(order.price)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(None);
    };
    let o = Locked {
        account_id: r.get("account_id"),
        user_id: r.get("user_id"),
        ticker: r.get("ticker"),
        side: if r.get::<&str, _>("side") == "buy" {
            Side::Buy
        } else {
            Side::Sell
        },
        kind: match r.get::<&str, _>("type") {
            "limit" => "limit",
            "stop" => "stop",
            _ => "market",
        },
        qty: r.get("qty"),
        reduce_only: r.get("reduce_only"),
        take_profit: r.get("take_profit"),
        stop_loss: r.get("stop_loss"),
        oco_group: r.get("oco_group"),
    };
    let order_ref = OrderRef {
        id: order_id.to_owned(),
        ticker: o.ticker.clone(),
        side: side_str(o.side),
        kind: o.kind,
        qty: o.qty,
    };
    let outcome = |kind: &'static str, fill: Option<FillMsg>, reason: Option<String>| Outcome {
        user_id: o.user_id.clone(),
        account_id: o.account_id.clone(),
        event: Event {
            kind,
            order: order_ref.clone(),
            fill,
            reason,
        },
    };

    let (balance, fee_rate): (f64, f64) =
        sqlx::query_as("SELECT balance, fee_rate FROM paper_account WHERE id = $1::uuid")
            .bind(&o.account_id)
            .fetch_one(&mut *tx)
            .await?;
    let positions: Vec<(String, f64, f64)> = sqlx::query_as(
        "SELECT ticker, qty, avg_price FROM paper_position WHERE account_id = $1::uuid FOR UPDATE",
    )
    .bind(&o.account_id)
    .fetch_all(&mut *tx)
    .await?;
    let current = positions
        .iter()
        .find(|p| p.0 == o.ticker)
        .map_or_else(Position::default, |p| Position { qty: p.1, avg: p.2 });
    let others: f64 = positions
        .iter()
        .filter(|p| p.0 != o.ticker)
        .map(|p| ledger::notional(Position { qty: p.1, avg: p.2 }))
        .sum();

    let mut q = if o.side == Side::Buy { o.qty } else { -o.qty };
    if o.reduce_only {
        q = ledger::reduce_only(current, q);
        if q.abs() < DUST {
            finish(&mut tx, order_id, "cancelled", "Nothing to reduce").await?;
            tx.commit().await?;
            return Ok(Some(outcome(
                "cancelled",
                None,
                Some("Nothing to reduce".into()),
            )));
        }
    }
    let fee = q.abs() * price * fee_rate;
    let applied = ledger::apply(current, q, price);
    let new_balance = balance + applied.realized - fee;
    // The part of this fill that opened or added to a position (the rest closed one).
    let opened = if applied.position.qty.signum() == q.signum() {
        q.abs().min(applied.position.qty.abs())
    } else {
        0.0
    };
    if opened > DUST && others + ledger::notional(applied.position) > new_balance {
        let reason = "Insufficient buying power".to_owned();
        finish(&mut tx, order_id, "rejected", &reason).await?;
        tx.commit().await?;
        return Ok(Some(outcome("rejected", None, Some(reason))));
    }

    sqlx::query("UPDATE paper_account SET balance = $2 WHERE id = $1::uuid")
        .bind(&o.account_id)
        .bind(new_balance)
        .execute(&mut *tx)
        .await?;
    if applied.position.is_flat() {
        sqlx::query("DELETE FROM paper_position WHERE account_id = $1::uuid AND ticker = $2")
            .bind(&o.account_id)
            .bind(&o.ticker)
            .execute(&mut *tx)
            .await?;
    } else {
        // A flip restarts the position's clock.
        let reopened = current.is_flat() || current.qty.signum() != applied.position.qty.signum();
        sqlx::query(
            "INSERT INTO paper_position (account_id, ticker, qty, avg_price)
             VALUES ($1::uuid, $2, $3, $4)
             ON CONFLICT (account_id, ticker) DO UPDATE
               SET qty = EXCLUDED.qty, avg_price = EXCLUDED.avg_price,
                   opened_at = CASE WHEN $5 THEN now() ELSE paper_position.opened_at END",
        )
        .bind(&o.account_id)
        .bind(&o.ticker)
        .bind(applied.position.qty)
        .bind(applied.position.avg)
        .bind(reopened)
        .execute(&mut *tx)
        .await?;
    }
    let fill_row = sqlx::query(
        "INSERT INTO paper_fill (account_id, order_id, ticker, side, qty, price, fee, realized_pnl)
         VALUES ($1::uuid, $2::uuid, $3, $4::paper_side, $5, $6, $7, $8)
         RETURNING id::text, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS created_at",
    )
    .bind(&o.account_id)
    .bind(order_id)
    .bind(&o.ticker)
    .bind(side_str(o.side))
    .bind(q.abs())
    .bind(price)
    .bind(fee)
    .bind(applied.realized)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE paper_order SET status = 'filled', filled_qty = $2, filled_price = $3, updated_at = now()
         WHERE id = $1::uuid",
    )
    .bind(order_id)
    .bind(q.abs())
    .bind(price)
    .execute(&mut *tx)
    .await?;

    // One leg of a bracket filled: the other leg is void.
    if let Some(group) = &o.oco_group {
        sqlx::query(
            "UPDATE paper_order SET status = 'cancelled', reason = 'OCO', updated_at = now()
             WHERE oco_group = $1::uuid AND id <> $2::uuid AND status = 'open'",
        )
        .bind(group)
        .bind(order_id)
        .execute(&mut *tx)
        .await?;
    }
    // Closed or flipped: reduce-only orders of the old position have nothing left to close
    // (left open, they would close the new one).
    let closed = !current.is_flat()
        && (applied.position.is_flat() || applied.position.qty.signum() != current.qty.signum());
    if closed {
        sqlx::query(
            "UPDATE paper_order SET status = 'cancelled', reason = 'Position closed', updated_at = now()
             WHERE account_id = $1::uuid AND ticker = $2 AND reduce_only AND status = 'open'",
        )
        .bind(&o.account_id)
        .bind(&o.ticker)
        .execute(&mut *tx)
        .await?;
    }
    // Bracket: take-profit limit and stop-loss stop that close exactly what this opened. An
    // order that only closed a position has nothing to protect: its exits would wait for, and
    // then close, a later position.
    let exit = if o.side == Side::Buy { "sell" } else { "buy" };
    for (kind, level) in [("limit", o.take_profit), ("stop", o.stop_loss)] {
        if let Some(level) = level.filter(|_| opened > DUST) {
            sqlx::query(
                "INSERT INTO paper_order
                   (account_id, ticker, side, type, qty, limit_price, stop_price, reduce_only, parent_id, oco_group)
                 VALUES ($1::uuid, $2, $3::paper_side, $4::paper_order_type, $5,
                         CASE WHEN $4 = 'limit' THEN $6 END, CASE WHEN $4 = 'stop' THEN $6 END,
                         true, $7::uuid, $7::uuid)",
            )
            .bind(&o.account_id)
            .bind(&o.ticker)
            .bind(exit)
            .bind(kind)
            .bind(opened)
            .bind(level)
            .bind(order_id)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;

    let fill = FillMsg {
        id: fill_row.get("id"),
        order_id: order_id.to_owned(),
        ticker: o.ticker.clone(),
        side: side_str(o.side),
        qty: q.abs(),
        price,
        fee,
        realized_pnl: applied.realized,
        created_at: fill_row.get("created_at"),
    };
    Ok(Some(outcome("fill", Some(fill), None)))
}
