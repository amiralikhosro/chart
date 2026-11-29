use anyhow::Result;
use serde::Serialize;
use sqlx::{PgPool, Row};

use crate::engine::{AlertDef, Condition};

const SELECT: &str = "SELECT id::text, user_id, ticker, condition::text AS condition, price, \
     frequency::text AS frequency, message, webhook_url, webhook_secret \
     FROM alert WHERE status = 'active'";

fn to_def(r: &sqlx::postgres::PgRow) -> Option<AlertDef> {
    Some(AlertDef {
        id: r.get("id"),
        user_id: r.get("user_id"),
        ticker: r.get("ticker"),
        condition: Condition::parse(r.get::<&str, _>("condition"))?,
        level: r.get("price"),
        once: r.get::<&str, _>("frequency") == "once",
        message: r.get("message"),
        webhook_url: r.get("webhook_url"),
        webhook_secret: r.get("webhook_secret"),
    })
}

pub async fn load_all(pool: &PgPool) -> Result<Vec<AlertDef>> {
    Ok(sqlx::query(SELECT)
        .fetch_all(pool)
        .await?
        .iter()
        .filter_map(to_def)
        .collect())
}

pub async fn load_user(pool: &PgPool, user_id: &str) -> Result<Vec<AlertDef>> {
    let sql = format!("{SELECT} AND user_id = $1");
    Ok(sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(user_id)
        .fetch_all(pool)
        .await?
        .iter()
        .filter_map(to_def)
        .collect())
}

/// Event as sent to the browser (matches `AlertEvent` in @repo/types).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventMsg {
    pub id: String,
    pub alert_id: String,
    pub ticker: String,
    pub condition: &'static str,
    pub level: f64,
    pub price: f64,
    pub message: String,
    pub fired_at: String,
}

/// Records a fire. Idempotent across instances: the guarded UPDATE only succeeds while the
/// alert is still active, so a duplicate evaluation (or a just-paused alert) records nothing.
pub async fn record_fire(pool: &PgPool, a: &AlertDef, price: f64) -> Result<Option<EventMsg>> {
    let mut tx = pool.begin().await?;
    // The cooldown lives in the predicate too, so two evaluator instances can't both
    // record an every-time alert within the same window.
    let updated = sqlx::query(
        "UPDATE alert SET last_triggered_at = now(), \
           status = CASE WHEN frequency = 'once' THEN 'triggered'::alert_status ELSE status END \
         WHERE id = $1::uuid AND status = 'active' \
           AND (frequency = 'once' OR last_triggered_at IS NULL \
                OR last_triggered_at <= now() - interval '60 seconds')",
    )
    .bind(&a.id)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        tx.rollback().await?;
        return Ok(None);
    }
    let row = sqlx::query(
        "INSERT INTO alert_event (alert_id, user_id, ticker, condition, level, price, message) \
         VALUES ($1::uuid, $2, $3, $4::alert_condition, $5, $6, $7) \
         RETURNING id::text, to_char(fired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS fired_at",
    )
    .bind(&a.id)
    .bind(&a.user_id)
    .bind(&a.ticker)
    .bind(a.condition.as_str())
    .bind(a.level)
    .bind(price)
    .bind(&a.message)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(EventMsg {
        id: row.get("id"),
        alert_id: a.id.clone(),
        ticker: a.ticker.clone(),
        condition: a.condition.as_str(),
        level: a.level,
        price,
        message: a.message.clone(),
        fired_at: row.get("fired_at"),
    }))
}

pub async fn set_webhook_status(pool: &PgPool, event_id: &str, status: i16) -> Result<()> {
    sqlx::query("UPDATE alert_event SET webhook_status = $2 WHERE id = $1::uuid")
        .bind(event_id)
        .bind(status)
        .execute(pool)
        .await?;
    Ok(())
}

/// Latest stored close per ticker: seeds the engine so crossings during a restart are
/// completed by the first live update.
pub async fn latest_closes(pool: &PgPool) -> Result<Vec<(String, f64)>> {
    let rows = sqlx::query(
        "SELECT s.ticker, b.close FROM market.symbols s \
         CROSS JOIN LATERAL (SELECT close FROM market.bars_1m WHERE symbol_id = s.id \
                             ORDER BY ts DESC LIMIT 1) b",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|r| (r.get("ticker"), r.get("close")))
        .collect())
}

/// Event retention: every-time alerts can write up to 1 440 rows a day.
pub async fn prune_events(pool: &PgPool, days: i32) -> Result<u64> {
    let res =
        sqlx::query("DELETE FROM alert_event WHERE fired_at < now() - make_interval(days => $1)")
            .bind(days)
            .execute(pool)
            .await?;
    Ok(res.rows_affected())
}
