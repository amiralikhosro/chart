use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use alerts::engine::{BarTick, Engine, Fire, Seen};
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

/// Redis key: the last update of every ticker with alerts (JSON). Outlives a restart.
const MEMORY_KEY: &str = "alerts:memory";
/// Crossings older than this are no news.
const MAX_GAP_SECS: f64 = 86_400.0;
/// Time ingest gets to fetch bars it missed.
const BACKFILL_WAIT: Duration = Duration::from_secs(120);

/// Minutes between two live updates of a ticker.
struct Hole {
    ticker: String,
    from: Seen,
    /// Start of the bar that ended it.
    until: i64,
    noticed: Instant,
}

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
    holes: Mutex<Vec<Hole>>,
    /// Notifications, pushes and webhooks under way.
    deliveries: AtomicUsize,
    /// Signalled when the script alert set changes (the price stream resubscribes).
    scripts_changed: tokio::sync::Notify,
}

fn flag(key: &str) -> bool {
    std::env::var(key).is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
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
        holes: Mutex::default(),
        deliveries: AtomicUsize::new(0),
        pool,
    });
    if ctx.pusher.is_none() {
        tracing::info!("VAPID_PRIVATE_KEY not set: Web Push disabled");
    }

    // Subscribe to changes before the initial load so nothing slips between them.
    let listener = listen(&database_url).await?;
    load_memory(&ctx).await;
    reload_all(&ctx).await?;
    tokio::spawn(check_holes(ctx.clone()));
    tokio::spawn(resend_webhooks(ctx.clone()));
    tokio::spawn(watch_changes(ctx.clone(), listener));
    tokio::spawn(prune(ctx.clone()));
    tokio::spawn(reload_periodically(ctx.clone()));

    tokio::select! {
        () = watch_prices(ctx.clone(), client) => {}
        () = shutdown_signal() => tracing::info!("shutting down"),
    }
    wind_down(&ctx).await;
    Ok(())
}

async fn listen(url: &str) -> Result<PgListener> {
    let mut l = PgListener::connect(url).await?;
    l.listen("alerts_changed").await?;
    Ok(l)
}

async fn reload_all(ctx: &Ctx) -> Result<()> {
    load_alerts(ctx).await?;
    match db::latest_closes(&ctx.pool).await {
        Ok(closes) => {
            let mut e = ctx.engine.lock().await;
            for (t, c) in &closes {
                e.seed(t, *c);
            }
        }
        Err(err) => tracing::warn!(error = %err, "could not seed last prices"),
    }
    let active = ctx.engine.lock().await.len();
    let scripts = ctx.scripts.lock().await.len();
    tracing::info!(active, scripts, "alerts loaded");
    Ok(())
}

async fn load_alerts(ctx: &Ctx) -> Result<()> {
    // Read under the lock: a NOTIFY handled in between would otherwise be undone by this
    // older copy.
    let mut e = ctx.engine.lock().await;
    e.replace_all(db::load_all(&ctx.pool).await?);
    drop(e);
    let mut s = ctx.scripts.lock().await;
    s.replace_all(db::load_scripts_all(&ctx.pool).await?);
    ctx.scripts_changed.notify_one();
    Ok(())
}

/// Notifications sent while Postgres was unreachable are lost without a trace.
async fn reload_periodically(ctx: Arc<Ctx>) {
    let mut every = tokio::time::interval(Duration::from_secs(60));
    every.tick().await; // the initial load
    loop {
        every.tick().await;
        if let Err(e) = load_alerts(&ctx).await {
            tracing::warn!(error = %e, "periodic reload failed");
        }
    }
}

/// Fires price alerts whose level was crossed while nobody watched (this service or Redis
/// was down), from the stored bars of that time.
async fn catch_up(ctx: &Arc<Ctx>) -> Result<()> {
    let oldest = unix_now() - MAX_GAP_SECS;
    let gaps: Vec<_> = ctx
        .engine
        .lock()
        .await
        .memory()
        .into_iter()
        .filter(|(_, seen)| seen.at > oldest)
        .map(|(ticker, seen)| (ticker, seen, None))
        .collect();
    fire_missed(ctx, &gaps, None).await
}

async fn fire_missed(
    ctx: &Arc<Ctx>,
    gaps: &[(String, Seen, Option<i64>)],
    noticed: Option<Instant>,
) -> Result<()> {
    if gaps.is_empty() {
        return Ok(());
    }
    let moves = db::moves_since(&ctx.pool, gaps).await?;
    let mut e = ctx.engine.lock().await;
    let fires: Vec<Fire> = moves
        .into_iter()
        .flat_map(|(ticker, from, m)| e.missed(&ticker, from, m, Instant::now(), noticed))
        .collect();
    drop(e);
    tracing::debug!(
        tickers = gaps.len(),
        "checked stored bars for missed crossings"
    );
    for fire in fires {
        tracing::info!(alert = %fire.alert.id, "crossed while not watching");
        track(ctx, deliver(ctx.clone(), fire));
    }
    Ok(())
}

/// Minutes skipped by the stream: usually quiet, sometimes lost with a venue's connection.
/// Ingest fetches those bars soon after, without publishing them, so look again then.
async fn check_holes(ctx: Arc<Ctx>) {
    let mut every = tokio::time::interval(Duration::from_secs(30));
    loop {
        every.tick().await;
        let due: Vec<Hole> = {
            let mut holes = ctx.holes.lock().await;
            let (due, later) = std::mem::take(&mut *holes)
                .into_iter()
                .partition(|h| h.noticed.elapsed() > BACKFILL_WAIT);
            *holes = later;
            due
        };
        let Some(first) = due.iter().map(|h| h.noticed).min() else {
            continue;
        };
        let gaps: Vec<_> = due
            .into_iter()
            .map(|h| (h.ticker, h.from, Some(h.until)))
            .collect();
        if let Err(e) = fire_missed(&ctx, &gaps, Some(first)).await {
            tracing::warn!(error = %e, "skipped minutes not checked");
        }
    }
}

/// Runs a delivery that a stop of the service waits for.
fn track(ctx: &Arc<Ctx>, work: impl Future<Output = ()> + Send + 'static) {
    struct Running(Arc<Ctx>);
    impl Drop for Running {
        fn drop(&mut self) {
            self.0.deliveries.fetch_sub(1, Ordering::SeqCst);
        }
    }
    ctx.deliveries.fetch_add(1, Ordering::SeqCst);
    let running = Running(ctx.clone());
    tokio::spawn(async move {
        work.await;
        drop(running);
    });
}

/// Before exiting: let deliveries finish (`docker stop` kills after ten seconds) and keep what
/// was last seen, so the next run continues from it.
async fn wind_down(ctx: &Ctx) {
    save_memory(ctx).await;
    for _ in 0..80 {
        if ctx.deliveries.load(Ordering::SeqCst) == 0 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    tracing::warn!("stopped with deliveries still running; webhooks are resent after the start");
}

async fn save_memory(ctx: &Ctx) {
    let memory = ctx.engine.lock().await.memory();
    let json = serde_json::to_string(&memory).unwrap_or_default();
    let mut redis = ctx.redis.clone();
    let saved: redis::RedisResult<()> = redis.set(MEMORY_KEY, json).await;
    if let Err(e) = saved {
        tracing::debug!(error = %e, "last seen prices not saved");
    }
}

async fn load_memory(ctx: &Ctx) {
    let mut redis = ctx.redis.clone();
    let json: redis::RedisResult<Option<String>> = redis.get(MEMORY_KEY).await;
    match json {
        Ok(Some(json)) => match serde_json::from_str(&json) {
            Ok(memory) => ctx.engine.lock().await.remember(memory),
            Err(e) => tracing::warn!(error = %e, "last seen prices unreadable"),
        },
        Ok(None) => {}
        Err(e) => tracing::warn!(error = %e, "last seen prices not loaded"),
    }
}

/// Webhooks the previous run was stopped in the middle of. Receivers can tell a repeat by the
/// event's id.
async fn resend_webhooks(ctx: Arc<Ctx>) {
    // By then every event of the previous run is over a minute old (see `undelivered`).
    tokio::time::sleep(Duration::from_secs(75)).await;
    match db::undelivered(&ctx.pool).await {
        Ok(list) => {
            for (url, secret, event) in list {
                tracing::info!(event = %event.id, "resending an unfinished webhook");
                let body = serde_json::to_string(&event).unwrap_or_default();
                send_webhook(&ctx, &url, &secret, &body, &event).await;
            }
        }
        Err(e) => tracing::warn!(error = %e, "unfinished webhooks not loaded"),
    }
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
    // Right after an outage the first use of a shared connection fails (that is how it learns
    // it is dead), and the updates below move the memory on: without a retry the gap is lost.
    for attempt in 1..=5 {
        let Err(e) = catch_up(ctx).await else { break };
        tracing::warn!(error = %e, attempt, "missed crossings not checked yet");
        tokio::time::sleep(Duration::from_secs(attempt)).await;
    }
    let mut noted = Instant::now();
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
        // Prices are flowing: everything up to now has been seen.
        if noted.elapsed() > Duration::from_secs(5) {
            noted = Instant::now();
            let ctx = ctx.clone();
            tokio::spawn(async move { save_memory(&ctx).await });
        }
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
                let (ticker, interval) = (bar.ticker.clone(), bar.interval.clone());
                track(
                    ctx,
                    evaluate_scripts(ctx.clone(), ticker, interval, closed, watching),
                );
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
        let started = Instant::now();
        let mut engine = ctx.engine.lock().await;
        let hole = engine.gap(&bar.ticker, b.time);
        let fires = engine.on_bar(&bar.ticker, tick, Instant::now(), unix_now());
        drop(engine);
        if let Some(from) = hole {
            ctx.holes.lock().await.push(Hole {
                ticker: bar.ticker,
                from,
                until: b.time,
                // Not after the fires above: they have seen the whole move.
                noticed: started,
            });
        }
        for fire in fires {
            track(ctx, deliver(ctx.clone(), fire));
        }
    }
}

async fn deliver(ctx: Arc<Ctx>, fire: Fire) {
    let a = &fire.alert;
    let recorded = retry(|| db::record_fire(&ctx.pool, a, fire.price, fire.level)).await;
    let event = match recorded {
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

/// A fire must survive a short database outage: three more tries over ~15 seconds. The
/// guarded UPDATE keeps a repeated write from recording twice.
async fn retry<T, F: Future<Output = Result<T>>>(mut f: impl FnMut() -> F) -> Result<T> {
    for wait in [1, 4, 10] {
        match f().await {
            Ok(v) => return Ok(v),
            Err(e) => tracing::warn!(error = %e, wait, "database not answering; retrying"),
        }
        tokio::time::sleep(Duration::from_secs(wait)).await;
    }
    f().await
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
    // All run over the same bars: enough for the one that needs most.
    let bars = alerts.iter().map(|a| a.history_bars()).max().unwrap_or(0);
    let read = || db::history(&ctx.pool, &ticker, &interval, closed.time, bars);
    let mut history = match retry(read).await {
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
        let recorded =
            retry(|| db::record_script_fire(&ctx.pool, &a, closed.close, closed.time)).await;
        let event = match recorded {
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
        // On its own: one user's slow webhook must not delay the next alert.
        let c = ctx.clone();
        track(&ctx, async move {
            notify(
                &c,
                &a.user_id,
                a.webhook_url.as_deref(),
                &a.webhook_secret,
                &event,
            )
            .await;
        });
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
    tokio::join!(send_pushes(ctx, user_id, event), async {
        if let Some(url) = webhook_url {
            send_webhook(ctx, url, secret, &body, event).await;
        }
    });
}

/// Up to three tries: receivers restart and rate-limit. The body carries the event's id, so
/// a receiver that got one twice can tell.
async fn send_webhook(ctx: &Ctx, url: &str, secret: &str, body: &str, event: &db::EventMsg) {
    let mut status = 0;
    for wait in [0, 5, 30] {
        tokio::time::sleep(Duration::from_secs(wait)).await;
        status = match ctx.webhooks.deliver(url, secret, body).await {
            Ok(code) => i16::try_from(code).unwrap_or(0),
            Err(e) => {
                tracing::warn!(error = %e, alert = %event.alert_id, "webhook refused/failed");
                0
            }
        };
        // Anything else is the receiver's final answer.
        if status != 0 && status != 408 && status != 429 && status < 500 {
            break;
        }
    }
    if let Err(e) = db::set_webhook_status(&ctx.pool, &event.id, status).await {
        tracing::warn!(error = %e, "webhook status not recorded");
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
        // Push services have bad moments too; a refusal of the request itself is final.
        let mut sent = pusher.send(&sub, &payload).await;
        for wait in [2, 10] {
            let again = match &sent {
                Ok(Outcome::Failed(status)) => *status == 429 || *status >= 500,
                Ok(_) => false,
                Err(e) => e.is::<reqwest::Error>(),
            };
            if !again {
                break;
            }
            tokio::time::sleep(Duration::from_secs(wait)).await;
            sent = pusher.send(&sub, &payload).await;
        }
        match sent {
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
