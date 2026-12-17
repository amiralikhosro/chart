use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use broker::db;
use broker::engine::{Book, Tick, Trigger};
use futures_util::StreamExt;
use redis::AsyncCommands;
use serde::Deserialize;
use sqlx::PgPool;
use sqlx::postgres::{PgListener, PgPoolOptions};
use tokio::sync::{Mutex, mpsc};
use tracing_subscriber::EnvFilter;

#[derive(Deserialize)]
struct BarMsg {
    ticker: String,
    bar: Ohlc,
}

#[derive(Deserialize)]
struct Ohlc {
    time: i64,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
}

struct Ctx {
    pool: PgPool,
    redis: redis::aio::ConnectionManager,
    book: Mutex<Book>,
    /// Fills run one at a time, in trigger order: no two fills of an account interleave.
    queue: mpsc::UnboundedSender<Trigger>,
    /// Held from reading open orders to applying them, so an older read never overwrites
    /// a newer one.
    loading: Mutex<()>,
}

/// Safety net for change notifications lost while the database was unreachable.
const RELOAD_EVERY: Duration = Duration::from_secs(60);

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(0))
}

/// Ctrl+C, or the SIGTERM `docker stop` sends.
async fn shutdown_signal() {
    use tokio::signal::unix::{SignalKind, signal};
    match signal(SignalKind::terminate()) {
        Ok(mut term) => tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        },
        Err(_) => {
            let _ = tokio::signal::ctrl_c().await;
        }
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();
    let database_url = std::env::var("DATABASE_URL").context("DATABASE_URL")?;
    let redis_url = std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://localhost:6379".into());
    let pool = PgPoolOptions::new()
        .max_connections(4)
        .connect(&database_url)
        .await?;
    let client = redis::Client::open(redis_url)?;
    let (queue, triggers) = mpsc::unbounded_channel();
    let ctx = Arc::new(Ctx {
        redis: client.get_connection_manager().await?,
        book: Mutex::new(Book::default()),
        queue,
        loading: Mutex::new(()),
        pool,
    });

    // Listen before the initial load so no change slips between them.
    let mut listener = PgListener::connect(&database_url).await?;
    listener.listen("paper_changed").await?;
    reload_all(&ctx).await?;
    tokio::spawn(execute(ctx.clone(), triggers));
    tokio::spawn(watch_changes(ctx.clone(), listener));
    tokio::spawn(reload_periodically(ctx.clone()));

    tokio::select! {
        () = watch_prices(ctx.clone(), client) => {}
        () = shutdown_signal() => tracing::info!("shutting down"),
    }
    Ok(())
}

fn enqueue(ctx: &Ctx, triggers: Vec<Trigger>) {
    for t in triggers {
        let _ = ctx.queue.send(t);
    }
}

async fn reload_account(ctx: &Ctx, account_id: &str) {
    let _loading = ctx.loading.lock().await;
    match db::load_account(&ctx.pool, account_id).await {
        Ok(orders) => {
            let mut book = ctx.book.lock().await;
            let t = book.replace_account(account_id, orders, unix_now());
            drop(book);
            enqueue(ctx, t);
        }
        Err(e) => tracing::error!(error = %e, account = account_id, "reload failed"),
    }
}

async fn reload_all(ctx: &Ctx) -> Result<()> {
    let _loading = ctx.loading.lock().await;
    let all = db::load_all(&ctx.pool).await?;
    let mut book = ctx.book.lock().await;
    let triggers = book.replace_all(all, unix_now());
    tracing::debug!(open = book.len(), "open orders loaded");
    drop(book);
    enqueue(ctx, triggers);
    Ok(())
}

async fn reload_periodically(ctx: Arc<Ctx>) {
    loop {
        tokio::time::sleep(RELOAD_EVERY).await;
        if let Err(e) = reload_all(&ctx).await {
            tracing::error!(error = %e, "periodic reload failed");
        }
    }
}

async fn watch_changes(ctx: Arc<Ctx>, mut listener: PgListener) {
    loop {
        match listener.try_recv().await {
            Ok(Some(n)) => reload_account(&ctx, n.payload()).await,
            // Reconnected: notifications may have been missed.
            Ok(None) => {
                tracing::warn!("change listener reconnected; reloading all orders");
                if let Err(e) = reload_all(&ctx).await {
                    tracing::error!(error = %e, "reload failed");
                }
            }
            Err(e) => {
                tracing::error!(error = %e, "listener error");
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
}

async fn execute(ctx: Arc<Ctx>, mut triggers: mpsc::UnboundedReceiver<Trigger>) {
    while let Some(t) = triggers.recv().await {
        let account = t.order.account_id.clone();
        match retry(|| db::fill(&ctx.pool, &t.order, t.price)).await {
            Ok(Some(out)) => {
                tracing::info!(
                    order = %t.order.id, ticker = %t.order.ticker, price = t.price,
                    outcome = out.event.kind, "order executed"
                );
                let body = serde_json::to_string(&out.event).unwrap_or_default();
                let mut redis = ctx.redis.clone();
                let sent: redis::RedisResult<()> = redis
                    .publish(format!("paper:user:{}", out.user_id), body)
                    .await;
                if let Err(e) = sent {
                    tracing::warn!(error = %e, "publish failed");
                }
            }
            Ok(None) => {} // no longer open, or repriced meanwhile
            Err(e) => tracing::error!(error = %e, order = %t.order.id, "fill failed"),
        }
        // Brackets/OCO changed the account's open orders (and a failed fill must return).
        reload_account(&ctx, &account).await;
    }
}

/// Waits between tries of a fill the database couldn't take.
const FILL_RETRIES: [u64; 3] = [1, 4, 10];

/// A triggered order must fill at its trigger: a reloaded one is checked against the last price
/// only, and a stop hit by a wick would be forgotten. The guarded UPDATE in `fill` keeps a
/// repeated try from filling twice.
async fn retry<T, F: Future<Output = Result<T>>>(mut f: impl FnMut() -> F) -> Result<T> {
    for wait in FILL_RETRIES {
        match f().await {
            Err(e) if db::transient(&e) => {
                tracing::warn!(error = %e, wait, "fill not stored; retrying");
                tokio::time::sleep(Duration::from_secs(wait)).await;
            }
            done => return done,
        }
    }
    f().await
}

async fn watch_prices(ctx: Arc<Ctx>, client: redis::Client) {
    let mut backoff = Duration::from_secs(1);
    loop {
        let started = Instant::now();
        match price_loop(&ctx, &client).await {
            Ok(()) => tracing::warn!("price stream ended"),
            Err(e) => tracing::error!(error = %e, "price stream failed"),
        }
        // A connection that lived a while was healthy: start the backoff over.
        if started.elapsed() > Duration::from_secs(60) {
            backoff = Duration::from_secs(1);
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(30));
    }
}

async fn price_loop(ctx: &Arc<Ctx>, client: &redis::Client) -> redis::RedisResult<()> {
    let mut pubsub = client.get_async_pubsub().await?;
    pubsub.psubscribe("bars:*:1m").await?;
    tracing::info!("watching live prices");
    let mut messages = pubsub.on_message();
    while let Some(msg) = messages.next().await {
        let payload: String = msg.get_payload()?;
        let Ok(m) = serde_json::from_str::<BarMsg>(&payload) else {
            continue;
        };
        let b = m.bar;
        let tick = Tick {
            time: b.time,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
        };
        let t = ctx.book.lock().await.on_tick(&m.ticker, tick, unix_now());
        enqueue(ctx, t);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[tokio::test(start_paused = true)]
    async fn a_fill_survives_a_short_database_outage_but_not_a_refusal() {
        let tries = Cell::new(0);
        let filled = retry(|| {
            tries.set(tries.get() + 1);
            let n = tries.get();
            async move {
                if n < 3 {
                    Err(sqlx::Error::PoolTimedOut.into())
                } else {
                    Ok(n)
                }
            }
        })
        .await;
        assert_eq!(filled.unwrap(), 3);

        tries.set(0);
        let refused: Result<()> = retry(|| {
            tries.set(tries.get() + 1);
            async { Err(sqlx::Error::RowNotFound.into()) }
        })
        .await;
        assert!(refused.is_err());
        assert_eq!(tries.get(), 1);
    }
}
