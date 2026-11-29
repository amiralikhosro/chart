//! 24h market statistics for every tracked symbol, from one all-market stream
//! (`!miniTicker@arr`, changed symbols only, every second), written in batches to
//! `market.symbol_stats` for the screener, heatmap and symbol pages.

use std::collections::HashMap;
use std::time::Duration;

use futures_util::StreamExt;
use sqlx::PgPool;
use tokio_tungstenite::tungstenite::Message;

use crate::proxy;
use crate::store;
use crate::universe::{self, Stats};

const FLUSH_EVERY: Duration = Duration::from_secs(5);
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

pub struct StatsFeed {
    pub ws_base: String,
    pub pool: PgPool,
    /// Exchange symbol → symbol id, tracked symbols only.
    pub ids: HashMap<String, i32>,
}

impl StatsFeed {
    pub async fn run(self) {
        let url = format!("{}/stream?streams=!miniTicker@arr", self.ws_base);
        let mut backoff = Duration::from_secs(1);
        loop {
            match proxy::connect(&url).await {
                Ok(ws) => {
                    tracing::info!("stats stream connected");
                    backoff = Duration::from_secs(1);
                    if let Err(e) = self.consume(ws).await {
                        tracing::warn!(error = %e, "stats stream ended");
                    }
                }
                Err(e) => tracing::error!(error = %e, "stats stream connect failed"),
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(60));
        }
    }

    async fn consume(&self, mut ws: proxy::Ws) -> anyhow::Result<()> {
        let mut pending: HashMap<i32, Stats> = HashMap::new();
        let mut tick = tokio::time::interval(FLUSH_EVERY);
        let mut last_msg = tokio::time::Instant::now();
        loop {
            tokio::select! {
                msg = ws.next() => {
                    last_msg = tokio::time::Instant::now();
                    match msg {
                        Some(Ok(Message::Text(text))) => match universe::parse_mini_tickers(&text) {
                            Ok(rows) => {
                                for (sym, s) in rows {
                                    if let Some(&id) = self.ids.get(&sym) {
                                        pending.insert(id, s);
                                    }
                                }
                            }
                            Err(e) => tracing::debug!(error = %e, "ignored stats message"),
                        },
                        Some(Ok(Message::Close(frame))) => anyhow::bail!("closed by server: {frame:?}"),
                        Some(Ok(_)) => {}
                        Some(Err(e)) => return Err(e.into()),
                        None => anyhow::bail!("stream ended"),
                    }
                }
                _ = tick.tick() => {
                    if last_msg.elapsed() > IDLE_TIMEOUT {
                        anyhow::bail!("idle for {IDLE_TIMEOUT:?}");
                    }
                    let rows: Vec<(i32, Stats)> = pending.drain().collect();
                    if let Err(e) = store::upsert_stats(&self.pool, &rows).await {
                        tracing::error!(error = %e, "stats upsert failed");
                    }
                }
            }
        }
    }
}
