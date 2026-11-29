//! Realtime gateway: one Redis pub/sub connection (`bars:*`) fanned out to WebSocket
//! clients through a broadcast channel per `ticker:interval`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::{
    Json, Router,
    extract::{
        State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    response::IntoResponse,
    routing::get,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc};
use tokio::task::JoinHandle;
use tower_http::{cors::CorsLayer, trace::TraceLayer};

pub const INTERVALS: &[&str] = &[
    "1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1D", "1W", "1M",
];
const MAX_SUBSCRIPTIONS: usize = 64;
/// Per-topic buffer; a client further behind than this skips ahead (Lagged).
const TOPIC_CAPACITY: usize = 256;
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
    Hello { version: &'static str },
    Subscribed { ticker: String, interval: String },
    Unsubscribed { ticker: String, interval: String },
    Pong,
    Error { message: String },
}

/// Topic registry shared by the Redis listener and all sockets.
#[derive(Default)]
pub struct Hub {
    topics: Mutex<HashMap<String, broadcast::Sender<Arc<str>>>>,
}

impl Hub {
    fn sender(&self, topic: &str) -> broadcast::Sender<Arc<str>> {
        self.topics
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(topic.to_owned())
            .or_insert_with(|| broadcast::channel(TOPIC_CAPACITY).0)
            .clone()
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
        topics.retain(|_, tx| tx.receiver_count() > 0);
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
    Json(serde_json::json!({ "status": "ok", "topics": hub.topic_count() }))
}

async fn ws_handler(ws: WebSocketUpgrade, State(hub): State<Arc<Hub>>) -> impl IntoResponse {
    ws.max_message_size(MAX_MESSAGE_BYTES)
        .max_frame_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| handle_socket(socket, hub))
}

fn encode(msg: &ServerMsg) -> Arc<str> {
    serde_json::to_string(msg).unwrap_or_default().into()
}

async fn handle_socket(socket: WebSocket, hub: Arc<Hub>) {
    let (mut sink, mut stream) = socket.split();
    let (out_tx, mut out_rx) = mpsc::channel::<Arc<str>>(512);

    let writer = tokio::spawn(async move {
        while let Some(text) = out_rx.recv().await {
            if sink
                .send(Message::Text(text.as_ref().into()))
                .await
                .is_err()
            {
                break;
            }
        }
    });

    let _ = out_tx
        .send(encode(&ServerMsg::Hello {
            version: env!("CARGO_PKG_VERSION"),
        }))
        .await;
    let mut subs: HashMap<String, JoinHandle<()>> = HashMap::new();

    while let Some(Ok(msg)) = stream.next().await {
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
    let mut backoff = Duration::from_secs(1);
    loop {
        let started = tokio::time::Instant::now();
        match listen(&url, &hub).await {
            Ok(()) => tracing::warn!("redis pub/sub stream ended"),
            Err(e) => tracing::error!(error = %e, "redis pub/sub failed"),
        }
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
    let mut every = tokio::time::interval(Duration::from_secs(30));
    loop {
        every.tick().await;
        let dropped = hub.prune();
        if dropped > 0 {
            tracing::debug!(dropped, "pruned idle topics");
        }
    }
}

async fn listen(url: &str, hub: &Hub) -> redis::RedisResult<()> {
    let mut pubsub = redis::Client::open(url)?.get_async_pubsub().await?;
    pubsub.psubscribe("bars:*").await?;
    tracing::info!("subscribed to redis bars:*");
    let mut messages = pubsub.on_message();
    while let Some(msg) = messages.next().await {
        let payload: String = msg.get_payload()?;
        hub.publish(msg.get_channel_name(), payload.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::*;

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
        assert!(topic(&format!("A:{}", "B".repeat(60)), "1m").is_err());
        assert!(topic("BINANCE:BTCUSDT.P", "1m").is_ok());
    }

    #[tokio::test]
    async fn health_is_ok() {
        let res = router(Arc::default())
            .oneshot(Request::get("/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        let body = res.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], br#"{"status":"ok","topics":0}"#);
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
