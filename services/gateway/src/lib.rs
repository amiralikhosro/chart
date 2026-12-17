//! Realtime gateway: one Redis pub/sub connection fanned out to WebSocket clients through
//! a broadcast channel per `ticker:interval`. The connection subscribes only to the
//! `bars:{ticker}:{interval}` channels some client is watching: ingest publishes every
//! interval of every symbol (thousands of messages a second), almost all unwatched.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{
        State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::{Semaphore, broadcast, mpsc};
use tokio::task::JoinHandle;
use tower_http::{cors::CorsLayer, trace::TraceLayer};

pub const INTERVALS: &[&str] = &[
    "1s", "1m", "2m", "3m", "5m", "10m", "15m", "30m", "45m", "1h", "2h", "3h", "4h", "6h", "8h",
    "12h", "1D", "3D", "1W", "1M", "3M", "6M", "12M",
];
/// A full watchlist (500 symbols) plus every chart of a layout.
const MAX_SUBSCRIPTIONS: usize = 600;
/// Per-topic buffer; a client further behind than this skips ahead (Lagged).
const TOPIC_CAPACITY: usize = 64;
/// Client commands: a burst (subscribing to everything on connect), then this rate.
const COMMAND_BURST: f64 = 1500.0;
const COMMANDS_PER_SEC: f64 = 30.0;
/// The server pings this often; browsers answer by themselves.
const PING_EVERY: Duration = Duration::from_secs(30);
/// A client silent for this long is gone (a laptop asleep, a dropped network).
const IDLE_TIMEOUT: Duration = Duration::from_secs(75);
/// One message that can't be sent for this long: the client stopped reading.
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
/// Sockets served at once unless `GATEWAY_MAX_CONNECTIONS` says otherwise.
pub const DEFAULT_MAX_CONNECTIONS: usize = 10_000;
/// Longest ticker accepted (`EXCHANGE:SYMBOL`): real ones are well under 30 characters.
const MAX_TICKER_LEN: usize = 40;
/// Client messages are tiny JSON commands.
const MAX_MESSAGE_BYTES: usize = 4096;

/// Messages sent by clients.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum ClientMsg {
    Subscribe { ticker: String, interval: String },
    Unsubscribe { ticker: String, interval: String },
    Ping,
}

/// Control messages sent to clients (bar updates are forwarded verbatim from ingest).
#[derive(Debug, Serialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum ServerMsg {
    Hello {
        version: &'static str,
    },
    Subscribed {
        ticker: String,
        interval: String,
    },
    Unsubscribed {
        ticker: String,
        interval: String,
    },
    Pong,
    /// Updates were lost (the gateway was cut off from Redis): reload recent bars.
    Resync,
    Error {
        message: String,
    },
}

/// Redis (un)subscriptions requested by the hub as topics appear and are pruned.
#[derive(Debug, PartialEq, Eq)]
pub enum RedisCmd {
    Subscribe(String),
    Unsubscribe(String),
}

/// Topic registry shared by the Redis listener and all sockets.
pub struct Hub {
    topics: Mutex<HashMap<String, broadcast::Sender<Arc<str>>>>,
    /// Sent while holding the `topics` lock, so commands are in topic-map order.
    cmds: mpsc::UnboundedSender<RedisCmd>,
    cmds_rx: Mutex<Option<mpsc::UnboundedReceiver<RedisCmd>>>,
    /// To every socket.
    all: broadcast::Sender<Arc<str>>,
    redis_up: AtomicBool,
    connections: Arc<Semaphore>,
}

impl Default for Hub {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_CONNECTIONS)
    }
}

impl Hub {
    #[must_use]
    pub fn new(max_connections: usize) -> Self {
        let (cmds, rx) = mpsc::unbounded_channel();
        Self {
            topics: Mutex::default(),
            cmds,
            cmds_rx: Mutex::new(Some(rx)),
            all: broadcast::channel(8).0,
            redis_up: AtomicBool::new(false),
            connections: Arc::new(Semaphore::new(max_connections)),
        }
    }

    fn sender(&self, topic: &str) -> broadcast::Sender<Arc<str>> {
        let mut topics = self.topics.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(tx) = topics.get(topic) {
            return tx.clone();
        }
        let tx = broadcast::channel(TOPIC_CAPACITY).0;
        topics.insert(topic.to_owned(), tx.clone());
        let _ = self.cmds.send(RedisCmd::Subscribe(topic.to_owned()));
        tx
    }

    /// The command stream for the Redis listener (once; `None` afterwards).
    pub fn take_commands(&self) -> Option<mpsc::UnboundedReceiver<RedisCmd>> {
        self.cmds_rx
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }

    /// Topics currently registered (resubscribed after a Redis reconnect).
    pub fn topic_keys(&self) -> Vec<String> {
        self.topics
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .keys()
            .cloned()
            .collect()
    }

    /// Deliver a payload published on Redis channel `bars:{ticker}:{interval}`.
    pub fn publish(&self, channel: &str, payload: Arc<str>) {
        let Some(topic) = channel.strip_prefix("bars:") else {
            return;
        };
        let sender = self
            .topics
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(topic)
            .cloned();
        if let Some(tx) = sender {
            let _ = tx.send(payload); // Err = no subscribers right now
        }
    }

    pub fn subscribe(&self, topic: &str) -> broadcast::Receiver<Arc<str>> {
        self.sender(topic).subscribe()
    }

    /// Drops topics nobody listens to any more (unsubscribed or disconnected clients), so
    /// clients cycling through made-up tickers can't grow the map without bound.
    pub fn prune(&self) -> usize {
        let mut topics = self.topics.lock().unwrap_or_else(PoisonError::into_inner);
        let before = topics.len();
        topics.retain(|topic, tx| {
            let keep = tx.receiver_count() > 0;
            if !keep {
                let _ = self.cmds.send(RedisCmd::Unsubscribe(topic.clone()));
            }
            keep
        });
        before - topics.len()
    }

    pub fn topic_count(&self) -> usize {
        self.topics
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }
}

/// Validates a subscription request and returns its topic key.
///
/// # Errors
/// Returns a message describing the invalid ticker or interval.
pub fn topic(ticker: &str, interval: &str) -> Result<String, String> {
    let valid_ticker = ticker.len() <= MAX_TICKER_LEN
        && ticker.split_once(':').is_some_and(|(ex, sym)| {
            !ex.is_empty()
                && !sym.is_empty()
                && ticker.chars().all(|c| {
                    c.is_ascii_uppercase()
                        || c.is_ascii_digit()
                        || matches!(c, ':' | '_' | '.' | '-')
                })
        });
    if !valid_ticker {
        return Err(format!("invalid ticker {ticker:?}"));
    }
    if !INTERVALS.contains(&interval) {
        return Err(format!("invalid interval {interval:?}"));
    }
    Ok(format!("{ticker}:{interval}"))
}

pub fn router(hub: Arc<Hub>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/ws", get(ws_handler))
        .with_state(hub)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
}

async fn health(State(hub): State<Arc<Hub>>) -> impl IntoResponse {
    let up = hub.redis_up.load(Ordering::Relaxed);
    let (code, status) = if up {
        (StatusCode::OK, "ok")
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, "redis unavailable")
    };
    (
        code,
        Json(serde_json::json!({ "status": status, "topics": hub.topic_count() })),
    )
}

async fn ws_handler(ws: WebSocketUpgrade, State(hub): State<Arc<Hub>>) -> Response {
    let Ok(slot) = hub.connections.clone().try_acquire_owned() else {
        tracing::warn!("connection limit reached");
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    ws.max_message_size(MAX_MESSAGE_BYTES)
        .max_frame_size(MAX_MESSAGE_BYTES)
        .on_upgrade(async move |socket| {
            handle_socket(socket, hub).await;
            drop(slot);
        })
}

/// Token bucket over one client's commands.
struct Budget {
    left: f64,
    at: Instant,
}

impl Budget {
    fn new(now: Instant) -> Self {
        Self {
            left: COMMAND_BURST,
            at: now,
        }
    }

    fn take(&mut self, now: Instant) -> bool {
        let refill = now.duration_since(self.at).as_secs_f64() * COMMANDS_PER_SEC;
        self.left = (self.left + refill).min(COMMAND_BURST);
        self.at = now;
        if self.left < 1.0 {
            return false;
        }
        self.left -= 1.0;
        true
    }
}

fn encode(msg: &ServerMsg) -> Arc<str> {
    serde_json::to_string(msg).unwrap_or_default().into()
}

async fn handle_socket(socket: WebSocket, hub: Arc<Hub>) {
    let (mut sink, mut stream) = socket.split();
    let (out_tx, mut out_rx) = mpsc::channel::<Arc<str>>(512);

    let mut writer = tokio::spawn(async move {
        let mut ping = tokio::time::interval(PING_EVERY);
        ping.tick().await;
        loop {
            let msg = tokio::select! {
                text = out_rx.recv() => match text {
                    Some(text) => Message::Text(text.as_ref().into()),
                    None => return,
                },
                _ = ping.tick() => Message::Ping(Bytes::new()),
            };
            if !matches!(
                tokio::time::timeout(SEND_TIMEOUT, sink.send(msg)).await,
                Ok(Ok(()))
            ) {
                return;
            }
        }
    });
    let mut budget = Budget::new(Instant::now());
    let announcements = tokio::spawn(forward(hub.all.subscribe(), out_tx.clone()));

    let _ = out_tx
        .send(encode(&ServerMsg::Hello {
            version: env!("CARGO_PKG_VERSION"),
        }))
        .await;
    let mut subs: HashMap<String, JoinHandle<()>> = HashMap::new();

    loop {
        let next = tokio::select! {
            // The client stopped reading, or is gone.
            _ = &mut writer => break,
            next = tokio::time::timeout(IDLE_TIMEOUT, stream.next()) => next,
        };
        let Ok(Some(Ok(msg))) = next else { break };
        if !budget.take(Instant::now()) {
            tracing::debug!("client sends too many commands; closing");
            break;
        }
        let text = match msg {
            Message::Text(t) => t,
            Message::Close(_) => break,
            _ => continue,
        };
        let reply = match serde_json::from_str::<ClientMsg>(&text) {
            Ok(ClientMsg::Ping) => ServerMsg::Pong,
            Ok(ClientMsg::Subscribe { ticker, interval }) => match topic(&ticker, &interval) {
                Err(message) => ServerMsg::Error { message },
                Ok(_) if subs.len() >= MAX_SUBSCRIPTIONS => ServerMsg::Error {
                    message: format!("subscription limit ({MAX_SUBSCRIPTIONS}) reached"),
                },
                Ok(key) => {
                    subs.entry(key).or_insert_with_key(|k| {
                        tokio::spawn(forward(hub.subscribe(k), out_tx.clone()))
                    });
                    ServerMsg::Subscribed { ticker, interval }
                }
            },
            Ok(ClientMsg::Unsubscribe { ticker, interval }) => {
                if let Ok(key) = topic(&ticker, &interval)
                    && let Some(task) = subs.remove(&key)
                {
                    task.abort();
                }
                ServerMsg::Unsubscribed { ticker, interval }
            }
            Err(e) => ServerMsg::Error {
                message: e.to_string(),
            },
        };
        if out_tx.send(encode(&reply)).await.is_err() {
            break;
        }
    }

    for task in subs.into_values() {
        task.abort();
    }
    announcements.abort();
    writer.abort();
}

async fn forward(mut rx: broadcast::Receiver<Arc<str>>, out: mpsc::Sender<Arc<str>>) {
    loop {
        match rx.recv().await {
            Ok(payload) => {
                if out.send(payload).await.is_err() {
                    return;
                }
            }
            // Slow client: drop the backlog and continue with fresh bars. Every update
            // carries the full bar, so skipping intermediate ticks loses nothing.
            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                tracing::debug!(skipped, "client lagged");
            }
            Err(broadcast::error::RecvError::Closed) => return,
        }
    }
}

/// Redis listener with reconnect. Runs forever.
pub async fn run_redis(url: String, hub: Arc<Hub>) {
    let Some(mut cmds) = hub.take_commands() else {
        tracing::error!("redis listener already running");
        return;
    };
    let mut backoff = Duration::from_secs(1);
    let mut connected_before = false;
    loop {
        let started = tokio::time::Instant::now();
        match listen(&url, &hub, &mut cmds, &mut connected_before).await {
            Ok(()) => tracing::warn!("redis pub/sub stream ended"),
            Err(e) => tracing::error!(error = %e, "redis pub/sub failed"),
        }
        hub.redis_up.store(false, Ordering::Relaxed);
        // A connection that lived a while was healthy: start the backoff over, so a blip
        // after an earlier outage doesn't cost the maximum wait.
        if started.elapsed() > Duration::from_secs(60) {
            backoff = Duration::from_secs(1);
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(30));
    }
}

/// Periodic cleanup of topics without listeners. Runs forever.
pub async fn prune_topics(hub: Arc<Hub>) {
    let mut every = tokio::time::interval(Duration::from_secs(5));
    loop {
        every.tick().await;
        let dropped = hub.prune();
        if dropped > 0 {
            tracing::debug!(dropped, "pruned idle topics");
        }
    }
}

async fn listen(
    url: &str,
    hub: &Hub,
    cmds: &mut mpsc::UnboundedReceiver<RedisCmd>,
    connected_before: &mut bool,
) -> redis::RedisResult<()> {
    let (mut sink, mut messages) = redis::Client::open(url)?.get_async_pubsub().await?.split();
    // Commands queued while disconnected are superseded by the current topic set; any
    // sent after this drain describe changes made after the snapshot below (replaying
    // them is idempotent).
    while cmds.try_recv().is_ok() {}
    let topics = hub.topic_keys();
    if !topics.is_empty() {
        let channels: Vec<String> = topics.iter().map(|t| format!("bars:{t}")).collect();
        sink.subscribe(&channels).await?;
    }
    tracing::info!(topics = topics.len(), "redis listener connected");
    hub.redis_up.store(true, Ordering::Relaxed);
    // Pub/sub keeps nothing for a listener that was away.
    if std::mem::replace(connected_before, true) {
        let _ = hub.all.send(encode(&ServerMsg::Resync));
    }
    loop {
        tokio::select! {
            msg = messages.next() => {
                let Some(msg) = msg else { return Ok(()) };
                let payload: String = msg.get_payload()?;
                hub.publish(msg.get_channel_name(), payload.into());
            }
            Some(cmd) = cmds.recv() => match cmd {
                RedisCmd::Subscribe(t) => sink.subscribe(format!("bars:{t}")).await?,
                RedisCmd::Unsubscribe(t) => sink.unsubscribe(format!("bars:{t}")).await?,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::*;

    #[test]
    fn full_interval_set_is_allowed() {
        for i in [
            "1s", "1m", "2m", "3m", "5m", "10m", "15m", "30m", "45m", "1h", "2h", "3h", "4h", "6h",
            "8h", "12h", "1D", "3D", "1W", "1M", "3M", "6M", "12M",
        ] {
            assert!(topic("A:B", i).is_ok(), "{i} refused");
        }
        assert!(topic("A:B", "7m").is_err());
        assert_eq!(INTERVALS.len(), 23);
    }

    #[tokio::test]
    async fn idle_topics_are_pruned_and_long_tickers_refused() {
        let hub = Hub::default();
        let rx = hub.subscribe("BINANCE:BTCUSDT:1m");
        let junk = hub.subscribe("X:JUNK:1m");
        drop(junk);
        assert_eq!(hub.prune(), 1);
        assert_eq!(hub.topic_count(), 1);
        drop(rx);
        assert_eq!(hub.prune(), 1);
        // Redis follows the topic set: subscribe on first use, unsubscribe on prune.
        let mut cmds = hub.take_commands().unwrap();
        let mut seen = Vec::new();
        while let Ok(c) = cmds.try_recv() {
            seen.push(c);
        }
        assert_eq!(
            seen,
            [
                RedisCmd::Subscribe("BINANCE:BTCUSDT:1m".into()),
                RedisCmd::Subscribe("X:JUNK:1m".into()),
                RedisCmd::Unsubscribe("X:JUNK:1m".into()),
                RedisCmd::Unsubscribe("BINANCE:BTCUSDT:1m".into()),
            ]
        );
        assert!(hub.take_commands().is_none());
        assert!(topic(&format!("A:{}", "B".repeat(60)), "1m").is_err());
        assert!(topic("BINANCE:BTCUSDT.P", "1m").is_ok());
    }

    #[tokio::test]
    async fn health_follows_redis() {
        let hub = Arc::new(Hub::default());
        hub.redis_up.store(true, Ordering::Relaxed);
        let res = router(hub)
            .oneshot(Request::get("/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        let body = res.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], br#"{"status":"ok","topics":0}"#);
        // Without Redis no client gets updates: that is not healthy.
        let res = router(Arc::default())
            .oneshot(Request::get("/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), 503);
    }

    #[test]
    fn commands_are_rate_limited_after_a_burst() {
        let t = Instant::now();
        let mut b = Budget::new(t);
        assert_eq!((0..2000).filter(|_| b.take(t)).count(), 1500);
        let later = t + Duration::from_secs(10);
        assert_eq!((0..2000).filter(|_| b.take(later)).count(), 300);
    }

    #[test]
    fn validates_topics() {
        assert_eq!(
            topic("BINANCE:BTCUSDT", "1h").unwrap(),
            "BINANCE:BTCUSDT:1h"
        );
        assert!(topic("btcusdt", "1h").is_err());
        assert!(topic("BINANCE:BTCUSDT", "7m").is_err());
        assert!(topic("BINANCE:BTC*", "1m").is_err());
    }

    #[tokio::test]
    async fn fans_out_only_to_matching_topic() {
        let hub = Hub::default();
        let mut btc = hub.subscribe("BINANCE:BTCUSDT:1m");
        let mut eth = hub.subscribe("BINANCE:ETHUSDT:1m");
        hub.publish("bars:BINANCE:BTCUSDT:1m", "tick".into());
        hub.publish("not-a-bar-channel", "x".into());
        assert_eq!(&*btc.recv().await.unwrap(), "tick");
        assert!(eth.try_recv().is_err());
    }

    #[tokio::test]
    async fn lagging_client_skips_ahead() {
        let hub = Hub::default();
        let rx = hub.subscribe("A:B:1m");
        for i in 0..(TOPIC_CAPACITY + 10) {
            hub.publish("bars:A:B:1m", i.to_string().into());
        }
        let (tx, mut out) = mpsc::channel(TOPIC_CAPACITY * 2);
        let task = tokio::spawn(forward(rx, tx));
        // First delivered message is past the dropped backlog, not an error/disconnect.
        let first: usize = out.recv().await.unwrap().parse().unwrap();
        assert!(first >= 10);
        task.abort();
    }
}
