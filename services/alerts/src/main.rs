use std::sync::Arc;
use std::time::{Duration, Instant};

use alerts::engine::{BarTick, Engine, Fire};
use alerts::push::{self, Outcome, Pusher};
use alerts::script::{self, ScriptAlert, Scripts};
use alerts::webhook::Webhooks;
use alerts::{db, engine};
use anyhow::{Context, Result};
use futures_util::StreamExt;
use redis::AsyncCommands;
use serde::Deserialize;
use sqlx::PgPool;
use sqlx::postgres::{PgListener, PgPoolOptions};
use tokio::sync::Mutex;
use tracing_subscriber::EnvFilter;

#[derive(Deserialize)]
struct BarMsg {
    ticker: String,
    interval: String,
    #[serde(default)]
    closed: bool,
    bar: Ohlc,
}

#[derive(Deserialize)]
struct Ohlc {
    time: i64,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
}

fn unix_now() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64())
}

/// Bars of history a script alert runs over (indicator warm-up).
const SCRIPT_HISTORY: i64 = 500;

struct Ctx {
    pool: PgPool,
    redis: redis::aio::ConnectionManager,
    webhooks: Webhooks,
    engine: Mutex<Engine>,
    scripts: Mutex<Scripts>,
    /// None when no VAPID key is configured (push disabled).
    pusher: Option<Pusher>,
    /// Script alert runs in flight at once (on the blocking pool).
    script_slots: tokio::sync::Semaphore,
    /// Signalled when the script alert set changes (the price stream resubscribes).
    scripts_changed: tokio::sync::Notify,
}

fn flag(key: &str) -> bool {
    std::env::var(key).is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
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
    let ctx = Arc::new(Ctx {
        redis: client.get_connection_manager().await?,
        webhooks: Webhooks::new(
            flag("ALERTS_ALLOW_PRIVATE_WEBHOOKS"),
            flag("ALERTS_WEBHOOK_USE_PROXY"),
        ),
        engine: Mutex::new(Engine::default()),
        scripts: Mutex::new(Scripts::default()),
        pusher: Pusher::from_env(),
        script_slots: tokio::sync::Semaphore::new(2),
        scripts_changed: tokio::sync::Notify::new(),
        pool,
    });
    if ctx.pusher.is_none() {
        tracing::info!("VAPID_PRIVATE_KEY not set: Web Push disabled");
    }

    // Subscribe to changes before the initial load so nothing slips between them.
    let listener = listen(&database_url).await?;
    reload_all(&ctx).await?;
    tokio::spawn(watch_changes(ctx.clone(), listener));
    tokio::spawn(prune(ctx.clone()));

    tokio::select! {
        () = watch_prices(ctx.clone(), client) => {}
        _ = tokio::signal::ctrl_c() => tracing::info!("shutting down"),
    }
    Ok(())
}

async fn listen(url: &str) -> Result<PgListener> {
    let mut l = PgListener::connect(url).await?;
    l.listen("alerts_changed").await?;
    Ok(l)
}

async fn reload_all(ctx: &Ctx) -> Result<()> {
    let all = db::load_all(&ctx.pool).await?;
    let mut e = ctx.engine.lock().await;
    e.replace_all(all);
    match db::latest_closes(&ctx.pool).await {
        Ok(closes) => closes.iter().for_each(|(t, c)| e.seed(t, *c)),
        Err(err) => tracing::warn!(error = %err, "could not seed last prices"),
    }
    tracing::info!(active = e.len(), "alerts loaded");
    drop(e);
    let scripts = db::load_scripts_all(&ctx.pool).await?;
    let mut s = ctx.scripts.lock().await;
    s.replace_all(scripts);
    tracing::info!(active = s.len(), "script alerts loaded");
    ctx.scripts_changed.notify_one();
    Ok(())
}

/// Per-user reloads on NOTIFY; a full reload whenever notifications may have been missed.
async fn watch_changes(ctx: Arc<Ctx>, mut listener: PgListener) {
    loop {
        match listener.try_recv().await {
            Ok(Some(n)) => {
                let user = n.payload().to_owned();
                match db::load_user(&ctx.pool, &user).await {
                    Ok(list) => ctx.engine.lock().await.replace_user(&user, list),
                    Err(e) => tracing::error!(error = %e, "reload user failed"),
                }
                match db::load_scripts_user(&ctx.pool, &user).await {
                    Ok(list) => {
                        ctx.scripts.lock().await.replace_user(&user, list);
                        ctx.scripts_changed.notify_one();
                    }
                    Err(e) => tracing::error!(error = %e, "reload user scripts failed"),
                }
            }
            // The connection dropped and sqlx reconnected: changes may have been missed.
            Ok(None) => {
                tracing::warn!("change listener reconnected; reloading all alerts");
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
    let (mut sink, mut messages) = client.get_async_pubsub().await?.split();
    // 1m updates carry every price change (price alerts). Script alerts need closed bars
    // of their own ticker/interval only: those channels are subscribed one by one and
    // follow the script set. (`bars:*` would deliver every interval of every symbol —
    // thousands of in-progress bars a second, all but a few irrelevant here.)
    sink.psubscribe("bars:*:1m").await?;
    let mut subscribed = std::collections::HashSet::<String>::new();
    let mut sync = true;
    tracing::info!("watching live prices");
    loop {
        if sync {
            sync = false;
            let wanted = ctx.scripts.lock().await.channels();
            let add: Vec<&String> = wanted.difference(&subscribed).collect();
            let drop: Vec<&String> = subscribed.difference(&wanted).collect();
            if !add.is_empty() {
                sink.subscribe(&add).await?;
            }
            if !drop.is_empty() {
                sink.unsubscribe(&drop).await?;
            }
            subscribed = wanted;
        }
        let msg = tokio::select! {
            msg = messages.next() => match msg {
                Some(m) => m,
                None => return Ok(()),
            },
            () = ctx.scripts_changed.notified() => {
                sync = true;
                continue;
            }
        };
        let minute = msg.get_channel_name().ends_with(":1m");
        let payload: String = msg.get_payload()?;
        // Script channels also carry in-progress bars: only their closes matter.
        if !minute && !payload.contains("\"closed\":true") {
            continue;
        }
        let Ok(bar) = serde_json::from_str::<BarMsg>(&payload) else {
            continue;
        };
        if bar.closed {
            let watching = ctx
                .scripts
                .lock()
                .await
                .watching(&bar.ticker, &bar.interval);
            if !watching.is_empty() {
                let b = &bar.bar;
                let closed = script::Bar {
                    time: b.time,
                    open: b.open,
                    high: b.high,
                    low: b.low,
                    close: b.close,
                    volume: b.volume,
                };
                tokio::spawn(evaluate_scripts(
                    ctx.clone(),
                    bar.ticker.clone(),
                    bar.interval.clone(),
                    closed,
                    watching,
                ));
            }
        }
        if !minute {
            continue;
        }
        let b = bar.bar;
        let tick = BarTick {
            time: b.time,
            high: b.high,
            low: b.low,
            close: b.close,
        };
        let fires = ctx
            .engine
            .lock()
            .await
            .on_bar(&bar.ticker, tick, Instant::now(), unix_now());
        for fire in fires {
            tokio::spawn(deliver(ctx.clone(), fire));
        }
    }
}

async fn deliver(ctx: Arc<Ctx>, fire: Fire) {
    let a = &fire.alert;
    let event = match db::record_fire(&ctx.pool, a, fire.price, fire.level).await {
        Ok(Some(e)) => e,
        Ok(None) => return, // no longer active (paused/edited/another instance won)
        Err(e) => {
            tracing::error!(error = %e, alert = %a.id, "recording fire failed");
            if a.once {
                ctx.engine.lock().await.restore(a.clone());
            }
            return;
        }
    };
    tracing::info!(alert = %a.id, ticker = %a.ticker, price = fire.price, "alert fired");
    notify(
        &ctx,
        &a.user_id,
        a.webhook_url.as_deref(),
        &a.webhook_secret,
        &event,
    )
    .await;
}

/// Runs every script alert watching a just-closed bar and fires those whose condition
/// holds on it.
async fn evaluate_scripts(
    ctx: Arc<Ctx>,
    ticker: String,
    interval: String,
    closed: script::Bar,
    alerts: Vec<Arc<ScriptAlert>>,
) {
    let mut history =
        match db::history(&ctx.pool, &ticker, &interval, closed.time, SCRIPT_HISTORY).await {
            Ok(h) => h,
            Err(e) => {
                tracing::error!(error = %e, %ticker, %interval, "script history failed");
                return;
            }
        };
    history.merge_last(closed);
    let history = Arc::new(history);
    for a in alerts {
        // Scripts are user code: run them on the blocking pool, a couple at a time, so a heavy
        // one never stalls price alerts, webhooks and pushes on the async workers.
        let Ok(permit) = ctx.script_slots.acquire().await else {
            return;
        };
        let (alert, h) = (a.clone(), history.clone());
        let fires = tokio::task::spawn_blocking(move || alert.fires_on_last(&h))
            .await
            .unwrap_or(false);
        drop(permit);
        if !fires {
            continue;
        }
        let event = match db::record_script_fire(&ctx.pool, &a, closed.close, closed.time).await {
            Ok(Some(e)) => e,
            Ok(None) => continue, // fired for this bar already / no longer active
            Err(e) => {
                tracing::error!(error = %e, alert = %a.id, "recording script fire failed");
                continue;
            }
        };
        if a.once {
            ctx.scripts.lock().await.remove(&a.id);
            ctx.scripts_changed.notify_one();
        }
        tracing::info!(alert = %a.id, %ticker, %interval, price = closed.close, "script alert fired");
        notify(
            &ctx,
            &a.user_id,
            a.webhook_url.as_deref(),
            &a.webhook_secret,
            &event,
        )
        .await;
    }
}

/// In-app notification (Redis → API SSE) and the signed webhook, if any.
async fn notify(
    ctx: &Ctx,
    user_id: &str,
    webhook_url: Option<&str>,
    secret: &str,
    event: &db::EventMsg,
) {
    let body = serde_json::to_string(event).unwrap_or_default();
    let mut redis = ctx.redis.clone();
    let published: redis::RedisResult<()> =
        redis.publish(format!("alerts:user:{user_id}"), &body).await;
    if let Err(e) = published {
        tracing::warn!(error = %e, "publish failed");
    }
    send_pushes(ctx, user_id, event).await;
    if let Some(url) = webhook_url {
        let status = match ctx.webhooks.deliver(url, secret, &body).await {
            Ok(code) => i16::try_from(code).unwrap_or(0),
            Err(e) => {
                tracing::warn!(error = %e, alert = %event.alert_id, "webhook refused/failed");
                0
            }
        };
        if let Err(e) = db::set_webhook_status(&ctx.pool, &event.id, status).await {
            tracing::warn!(error = %e, "webhook status not recorded");
        }
    }
}

/// Web Push to every browser the user enabled notifications in; dead subscriptions go.
async fn send_pushes(ctx: &Ctx, user_id: &str, event: &db::EventMsg) {
    let Some(pusher) = &ctx.pusher else { return };
    let subs = match db::push_subscriptions(&ctx.pool, user_id).await {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(error = %e, "push subscriptions not loaded");
            return;
        }
    };
    let payload = push::payload(
        &event.alert_id,
        &event.ticker,
        event.condition,
        event.level,
        event.price,
        &event.message,
    );
    for sub in subs {
        match pusher.send(&sub, &payload).await {
            Ok(Outcome::Delivered) => tracing::debug!(alert = %event.alert_id, "push delivered"),
            Ok(Outcome::Gone) => {
                tracing::info!(subscription = %sub.id, "push subscription expired; removing");
                if let Err(e) = db::delete_push_subscription(&ctx.pool, &sub.id).await {
                    tracing::warn!(error = %e, "expired subscription not removed");
                }
            }
            Ok(Outcome::Failed(status)) => {
                tracing::warn!(status, subscription = %sub.id, "push refused");
            }
            Err(e) => tracing::warn!(error = %e, subscription = %sub.id, "push failed"),
        }
    }
}

/// Hourly retention of fired-alert history.
async fn prune(ctx: Arc<Ctx>) {
    let mut every = tokio::time::interval(Duration::from_secs(3600));
    loop {
        every.tick().await;
        match db::prune_events(&ctx.pool, 30).await {
            Ok(n) if n > 0 => tracing::info!(deleted = n, "pruned alert events"),
            Ok(_) => {}
            Err(e) => tracing::warn!(error = %e, "pruning failed"),
        }
    }
}

// Keep the cooldown visible to readers of the binary (the SQL predicate mirrors it).
const _: Duration = engine::COOLDOWN;
