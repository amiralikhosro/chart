use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use broker::db;
use broker::engine::{Book, Order, Tick, Trigger};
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
        pool,
    });

    // Listen before the initial load so no change slips between them.
    let mut listener = PgListener::connect(&database_url).await?;
    listener.listen("paper_changed").await?;
    reload_all(&ctx).await?;
    tokio::spawn(execute(ctx.clone(), triggers));
    tokio::spawn(watch_changes(ctx.clone(), listener));

    tokio::select! {
        () = watch_prices(ctx.clone(), client) => {}
        _ = tokio::signal::ctrl_c() => tracing::info!("shutting down"),
    }
    Ok(())
}

fn enqueue(ctx: &Ctx, triggers: Vec<Trigger>) {
    for t in triggers {
        let _ = ctx.queue.send(t);
    }
}

/// Seeds the last price of symbols the book has none for (market orders fill at once).
async fn seed_prices(ctx: &Ctx, orders: &[Order]) {
    for o in orders {
        if ctx.book.lock().await.has_price(&o.ticker) {
            continue;
        }
        match db::latest_close(&ctx.pool, &o.ticker).await {
            Ok(Some(close)) => ctx.book.lock().await.seed(&o.ticker, close),
            Ok(None) => {}
            Err(e) => tracing::warn!(error = %e, ticker = %o.ticker, "price seed failed"),
        }
    }
}

async fn reload_account(ctx: &Ctx, account_id: &str) {
    match db::load_account(&ctx.pool, account_id).await {
        Ok(orders) => {
            seed_prices(ctx, &orders).await;
            let t = ctx.book.lock().await.replace_account(account_id, orders);
            enqueue(ctx, t);
        }
        Err(e) => tracing::error!(error = %e, account = account_id, "reload failed"),
    }
}

async fn reload_all(ctx: &Ctx) -> Result<()> {
    let all = db::load_all(&ctx.pool).await?;
    match db::latest_closes(&ctx.pool).await {
        Ok(closes) => {
            let mut b = ctx.book.lock().await;
            for (t, c) in &closes {
                b.seed(t, *c);
            }
        }
        Err(e) => tracing::warn!(error = %e, "could not seed last prices"),
    }
    let mut triggers = Vec::new();
    {
        let mut b = ctx.book.lock().await;
        b.clear();
        for (account, orders) in all {
            triggers.extend(b.replace_account(&account, orders));
        }
        tracing::info!(open = b.len(), "open orders loaded");
    }
    enqueue(ctx, triggers);
    Ok(())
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
        match db::fill(&ctx.pool, &t.order.id, t.price).await {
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
            Ok(None) => {} // no longer open
            Err(e) => tracing::error!(error = %e, order = %t.order.id, "fill failed"),
        }
        // Brackets/OCO changed the account's open orders (and a failed fill must return).
        reload_account(&ctx, &account).await;
    }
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
        let t = ctx.book.lock().await.on_tick(&m.ticker, tick);
        enqueue(ctx, t);
    }
    Ok(())
}
