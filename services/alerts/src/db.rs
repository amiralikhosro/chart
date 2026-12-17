use anyhow::Result;
use serde::Serialize;
use sqlx::{PgPool, Row};

use crate::engine::{AlertDef, Condition, Line, Move};
use crate::script::{Bar, History, ScriptAlert};

/// Price and drawing alerts: both are evaluated live on every 1m update.
const SELECT: &str = "SELECT id::text, user_id, ticker, condition::text AS condition, price, \
     line::text AS line, frequency::text AS frequency, message, webhook_url, webhook_secret \
     FROM alert WHERE status = 'active' AND kind IN ('price', 'drawing')";

fn to_def(r: &sqlx::postgres::PgRow) -> Option<AlertDef> {
    let line: Option<String> = r.get("line");
    let line = match line {
        Some(json) => Some(serde_json::from_str::<Line>(&json).ok()?),
        None => None,
    };
    let price: Option<f64> = r.get("price");
    if line.is_none() && price.is_none() {
        return None;
    }
    Some(AlertDef {
        id: r.get("id"),
        user_id: r.get("user_id"),
        ticker: r.get("ticker"),
        condition: Condition::parse(r.get::<&str, _>("condition"))?,
        level: price.unwrap_or(f64::NAN),
        line,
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
    /// Null for script alerts.
    pub condition: Option<&'static str>,
    pub level: Option<f64>,
    pub price: f64,
    pub message: String,
    pub fired_at: String,
}

/// Records a fire. Idempotent across instances: the guarded UPDATE only succeeds while the
/// alert is still active, so a duplicate evaluation (or a just-paused alert) records nothing.
/// `level`: the level crossed (a drawing alert's line price at that moment).
pub async fn record_fire(
    pool: &PgPool,
    a: &AlertDef,
    price: f64,
    level: f64,
) -> Result<Option<EventMsg>> {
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
    .bind(level)
    .bind(price)
    .bind(&a.message)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(EventMsg {
        id: row.get("id"),
        alert_id: a.id.clone(),
        ticker: a.ticker.clone(),
        condition: Some(a.condition.as_str()),
        level: Some(level),
        price,
        message: a.message.clone(),
        fired_at: row.get("fired_at"),
    }))
}

// ---------------------------------------------------------------- script alerts

const SCRIPT_SELECT: &str = "SELECT id::text, user_id, ticker, interval, script_source, \
     coalesce(script_inputs, '[]'::jsonb)::text AS inputs, alert_index, \
     frequency::text AS frequency, message, webhook_url, webhook_secret \
     FROM alert WHERE status = 'active' AND kind = 'script'";

fn to_script(r: &sqlx::postgres::PgRow) -> Option<ScriptAlert> {
    let id: String = r.get("id");
    let source: String = r.get("script_source");
    let compiled = match lang::check(&source) {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!(alert = %id, errors = e.len(), "script alert does not compile; skipped");
            return None;
        }
    };
    let alert_index = usize::try_from(r.get::<i16, _>("alert_index")).ok()?;
    let condition = compiled.meta.alerts.get(alert_index)?.message.clone();
    let message: String = r.get("message");
    Some(ScriptAlert {
        id,
        user_id: r.get("user_id"),
        ticker: r.get("ticker"),
        interval: r.get("interval"),
        inputs: serde_json::from_str(r.get::<&str, _>("inputs")).unwrap_or_default(),
        alert_index,
        message: if message.is_empty() {
            condition
        } else {
            message
        },
        once: r.get::<&str, _>("frequency") == "once",
        webhook_url: r.get("webhook_url"),
        webhook_secret: r.get("webhook_secret"),
        compiled,
    })
}

pub async fn load_scripts_all(pool: &PgPool) -> Result<Vec<ScriptAlert>> {
    Ok(sqlx::query(SCRIPT_SELECT)
        .fetch_all(pool)
        .await?
        .iter()
        .filter_map(to_script)
        .collect())
}

pub async fn load_scripts_user(pool: &PgPool, user_id: &str) -> Result<Vec<ScriptAlert>> {
    let sql = format!("{SCRIPT_SELECT} AND user_id = $1");
    Ok(sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(user_id)
        .fetch_all(pool)
        .await?
        .iter()
        .filter_map(to_script)
        .collect())
}

/// (base table, bucket expression, approximate step seconds) per interval, matching the
/// API's `time_bucket` queries (weeks Monday-aligned, months in UTC).
fn bucket(interval: &str) -> Option<(&'static str, &'static str, i64)> {
    Some(match interval {
        "1m" => ("market.bars_1m", "", 60),
        "2m" => ("market.bars_1m", "INTERVAL '2 minutes'", 120),
        "3m" => ("market.bars_1m", "INTERVAL '3 minutes'", 180),
        "5m" => ("market.bars_1m", "INTERVAL '5 minutes'", 300),
        "10m" => ("market.bars_1m", "INTERVAL '10 minutes'", 600),
        "15m" => ("market.bars_1m", "INTERVAL '15 minutes'", 900),
        "30m" => ("market.bars_1m", "INTERVAL '30 minutes'", 1800),
        "45m" => ("market.bars_1m", "INTERVAL '45 minutes'", 2700),
        "1h" => ("market.bars_1m", "INTERVAL '1 hour'", 3600),
        "2h" => ("market.bars_1m", "INTERVAL '2 hours'", 7200),
        "3h" => ("market.bars_1m", "INTERVAL '3 hours'", 10_800),
        "4h" => ("market.bars_1m", "INTERVAL '4 hours'", 14_400),
        "6h" => ("market.bars_1m", "INTERVAL '6 hours'", 21_600),
        "8h" => ("market.bars_1m", "INTERVAL '8 hours'", 28_800),
        "12h" => ("market.bars_1m", "INTERVAL '12 hours'", 43_200),
        "1D" => ("market.bars_1d", "", 86_400),
        "3D" => ("market.bars_1d", "INTERVAL '3 days'", 259_200),
        "1W" => ("market.bars_1d", "INTERVAL '1 week'", 604_800),
        "1M" => ("market.bars_1d", "INTERVAL '1 month'", 2_678_400),
        "3M" => ("market.bars_1d", "INTERVAL '3 months'", 8_035_200),
        "6M" => ("market.bars_1d", "INTERVAL '6 months'", 16_070_400),
        "12M" => ("market.bars_1d", "INTERVAL '12 months'", 32_140_800),
        _ => return None,
    })
}

/// The last `limit` bars of `ticker` at `interval` up to (excluding) `before`, oldest first.
/// Markets that close have far fewer bars than the clock says, so a short first read is
/// widened: 8x covers a 6.5 h trading day with weekends and holidays.
pub async fn history(
    pool: &PgPool,
    ticker: &str,
    interval: &str,
    before: i64,
    limit: i64,
) -> Result<History> {
    let h = history_since(pool, ticker, interval, before, limit, limit + 1).await?;
    if i64::try_from(h.len())? >= limit {
        return Ok(h);
    }
    history_since(pool, ticker, interval, before, limit, 8 * limit).await
}

async fn history_since(
    pool: &PgPool,
    ticker: &str,
    interval: &str,
    before: i64,
    limit: i64,
    steps: i64,
) -> Result<History> {
    let Some((table, iv, step)) = bucket(interval) else {
        anyhow::bail!("unknown interval {interval}");
    };
    let from = (before - step * steps).max(0);
    // Constants from `bucket` only; ticker/times/limit are parameters.
    let sql = if iv.is_empty() {
        format!(
            "SELECT extract(epoch FROM ts)::bigint AS t, open, high, low, close, volume FROM {table} \
             WHERE symbol_id = (SELECT id FROM market.symbols WHERE ticker = $1) \
               AND ts >= to_timestamp($2::float8) AND ts < to_timestamp($3::float8) \
             ORDER BY ts DESC LIMIT $4"
        )
    } else {
        let b = |col: &str| {
            // Month buckets need the timezone form of `time_bucket` (1M, 3M, 6M, 12M).
            if iv.contains("month") {
                format!("time_bucket({iv}, {col}, 'UTC')")
            } else {
                format!("time_bucket({iv}, {col})")
            }
        };
        format!(
            "SELECT extract(epoch FROM {bt})::bigint AS t, first(open, ts) AS open, max(high) AS high, \
                    min(low) AS low, last(close, ts) AS close, sum(volume) AS volume FROM {table} \
             WHERE symbol_id = (SELECT id FROM market.symbols WHERE ticker = $1) \
               AND ts >= {lower} AND ts < to_timestamp($3::float8) \
             GROUP BY 1 ORDER BY 1 DESC LIMIT $4",
            bt = b("ts"),
            lower = b("to_timestamp($2::float8)"),
        )
    };
    #[allow(clippy::cast_precision_loss)]
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(ticker)
        .bind(from as f64)
        .bind(before as f64)
        .bind(limit)
        .fetch_all(pool)
        .await?;
    let mut h = History::default();
    for r in rows.iter().rev() {
        h.push(Bar {
            time: r.get("t"),
            open: r.get("open"),
            high: r.get("high"),
            low: r.get("low"),
            close: r.get("close"),
            volume: r.get("volume"),
        });
    }
    Ok(h)
}

/// Records a script alert fire for the bar opening at `bar_time`. At most once per bar,
/// across instances: a fire for this bar (at or after its close) blocks another.
pub async fn record_script_fire(
    pool: &PgPool,
    a: &ScriptAlert,
    price: f64,
    bar_time: i64,
) -> Result<Option<EventMsg>> {
    let mut tx = pool.begin().await?;
    // Guarded on the bar itself, not on wall-clock time: a fire recorded late for one bar
    // must not suppress the next bar's.
    let updated = sqlx::query(
        "UPDATE alert SET last_triggered_at = now(), last_fired_bar = $2, \
           status = CASE WHEN frequency = 'once' THEN 'triggered'::alert_status ELSE status END \
         WHERE id = $1::uuid AND status = 'active' \
           AND (last_fired_bar IS NULL OR last_fired_bar < $2)",
    )
    .bind(&a.id)
    .bind(bar_time)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        tx.rollback().await?;
        return Ok(None);
    }
    let row = sqlx::query(
        "INSERT INTO alert_event (alert_id, user_id, ticker, price, message) \
         VALUES ($1::uuid, $2, $3, $4, $5) \
         RETURNING id::text, to_char(fired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS fired_at",
    )
    .bind(&a.id)
    .bind(&a.user_id)
    .bind(&a.ticker)
    .bind(price)
    .bind(&a.message)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(EventMsg {
        id: row.get("id"),
        alert_id: a.id.clone(),
        ticker: a.ticker.clone(),
        condition: None,
        level: None,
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
                             ORDER BY ts DESC LIMIT 1) b \
         WHERE s.tier IS NOT NULL",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|r| (r.get("ticker"), r.get("close")))
        .collect())
}

/// What each ticker with price alerts did since `since` (unix seconds): the last close before
/// it, then the range and last close after it. Only bars that began after `since` count.
pub async fn moves_since(pool: &PgPool, since: i64) -> Result<Vec<(String, f64, Move)>> {
    let rows = sqlx::query(
        "SELECT s.ticker, p.close AS prev, m.lo, m.hi, m.close FROM market.symbols s \
         CROSS JOIN LATERAL (SELECT close FROM market.bars_1m \
             WHERE symbol_id = s.id AND ts <= to_timestamp($1::float8) ORDER BY ts DESC LIMIT 1) p \
         CROSS JOIN LATERAL (SELECT min(low) AS lo, max(high) AS hi, last(close, ts) AS close \
             FROM market.bars_1m WHERE symbol_id = s.id AND ts > to_timestamp($1::float8)) m \
         WHERE m.close IS NOT NULL AND s.ticker IN \
             (SELECT ticker FROM alert WHERE status = 'active' AND kind = 'price')",
    )
    .bind(since as f64)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|r| {
            let m = Move {
                lo: r.get("lo"),
                hi: r.get("hi"),
                close: r.get("close"),
            };
            (r.get("ticker"), r.get("prev"), m)
        })
        .collect())
}

/// Active price alerts created before `since`: newer ones can't have missed it.
pub async fn alerts_before(pool: &PgPool, since: i64) -> Result<std::collections::HashSet<String>> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT id::text FROM alert WHERE status = 'active' AND kind = 'price' \
           AND created_at < to_timestamp($1::float8)",
    )
    .bind(since as f64)
    .fetch_all(pool)
    .await?;
    Ok(ids.into_iter().collect())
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

// ---------------------------------------------------------------- push subscriptions

pub async fn push_subscriptions(
    pool: &PgPool,
    user_id: &str,
) -> Result<Vec<crate::push::Subscription>> {
    let rows = sqlx::query(
        "SELECT id::text, endpoint, p256dh, auth FROM push_subscription WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|r| crate::push::Subscription {
            id: r.get("id"),
            endpoint: r.get("endpoint"),
            p256dh: r.get("p256dh"),
            auth: r.get("auth"),
        })
        .collect())
}

/// The push service says the subscription no longer exists.
pub async fn delete_push_subscription(pool: &PgPool, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM push_subscription WHERE id = $1::uuid")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}
