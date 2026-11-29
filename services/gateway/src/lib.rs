//! Phase 0 skeleton: health check + WebSocket endpoint speaking the subscribe protocol.
//! Market data fan-out (Redis Streams → clients) lands in Phase 1.

use axum::{
    Json, Router,
    extract::ws::{Message, WebSocket, WebSocketUpgrade},
    response::IntoResponse,
    routing::get,
};
use serde::{Deserialize, Serialize};
use tower_http::{cors::CorsLayer, trace::TraceLayer};

/// Messages sent by clients.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum ClientMsg {
    Subscribe { ticker: String, interval: String },
    Unsubscribe { ticker: String, interval: String },
    Ping,
}

/// Messages sent to clients.
#[derive(Debug, Serialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum ServerMsg {
    Hello { version: &'static str },
    Subscribed { ticker: String, interval: String },
    Unsubscribed { ticker: String, interval: String },
    Pong,
    Error { message: String },
}

pub fn router() -> Router {
    Router::new()
        .route(
            "/health",
            get(|| async { Json(serde_json::json!({ "status": "ok" })) }),
        )
        .route("/ws", get(ws_handler))
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
}

async fn ws_handler(ws: WebSocketUpgrade) -> impl IntoResponse {
    ws.on_upgrade(handle_socket)
}

/// Pure protocol step, kept separate from IO so it is unit-testable.
pub fn handle_text(text: &str) -> ServerMsg {
    match serde_json::from_str::<ClientMsg>(text) {
        Ok(ClientMsg::Subscribe { ticker, interval }) => ServerMsg::Subscribed { ticker, interval },
        Ok(ClientMsg::Unsubscribe { ticker, interval }) => {
            ServerMsg::Unsubscribed { ticker, interval }
        }
        Ok(ClientMsg::Ping) => ServerMsg::Pong,
        Err(e) => ServerMsg::Error {
            message: e.to_string(),
        },
    }
}

fn encode(msg: &ServerMsg) -> Message {
    Message::Text(serde_json::to_string(msg).unwrap_or_default().into())
}

async fn handle_socket(mut socket: WebSocket) {
    if socket
        .send(encode(&ServerMsg::Hello {
            version: env!("CARGO_PKG_VERSION"),
        }))
        .await
        .is_err()
    {
        return;
    }
    while let Some(Ok(msg)) = socket.recv().await {
        let reply = match msg {
            Message::Text(text) => handle_text(&text),
            Message::Close(_) => break,
            _ => continue,
        };
        if socket.send(encode(&reply)).await.is_err() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::*;

    #[tokio::test]
    async fn health_is_ok() {
        let res = router()
            .oneshot(Request::get("/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        let body = res.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], br#"{"status":"ok"}"#);
    }

    #[test]
    fn protocol_round_trip() {
        let reply = handle_text(r#"{"op":"subscribe","ticker":"BINANCE:BTCUSDT","interval":"1m"}"#);
        assert_eq!(
            serde_json::to_string(&reply).unwrap(),
            r#"{"op":"subscribed","ticker":"BINANCE:BTCUSDT","interval":"1m"}"#
        );
        assert!(matches!(handle_text(r#"{"op":"ping"}"#), ServerMsg::Pong));
        assert!(matches!(handle_text("nope"), ServerMsg::Error { .. }));
    }
}
