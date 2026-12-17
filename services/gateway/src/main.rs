use std::net::SocketAddr;
use std::sync::Arc;

use gateway::Hub;
use tracing_subscriber::EnvFilter;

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
async fn main() -> std::io::Result<()> {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let port: u16 = std::env::var("GATEWAY_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(4100);
    let max_connections = std::env::var("GATEWAY_MAX_CONNECTIONS")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(gateway::DEFAULT_MAX_CONNECTIONS);
    let redis_url = std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://localhost:6379".into());

    let hub = Arc::new(Hub::new(max_connections));
    tokio::spawn(gateway::run_redis(redis_url, hub.clone()));
    tokio::spawn(gateway::prune_topics(hub.clone()));

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(%addr, "gateway listening");

    axum::serve(listener, gateway::router(hub))
        .with_graceful_shutdown(shutdown_signal())
        .await
}
