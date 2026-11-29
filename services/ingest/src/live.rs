//! Live kline stream with reconnect + gap backfill on every (re)connect.

use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use futures_util::StreamExt;
use redis::aio::ConnectionManager;
use serde::Serialize;
use sqlx::PgPool;
use tokio_tungstenite::tungstenite::Message;

use crate::binance::{self, Bar, LiveKline, Rest};
use crate::store::{self, Table};
use crate::{Instruments, backfill, channel, proxy};

/// Message published to Redis and forwarded verbatim to browsers by the gateway.
#[derive(Serialize)]
pub struct BarMsg<'a> {
    pub op: &'static str,
    pub ticker: &'a str,
    pub interval: &'a str,
    pub closed: bool,
    pub bar: Bar,
}

pub struct Live {
    pub ws_base: String,
    pub rest: Arc<Rest>,
    pub pool: PgPool,
    pub redis: ConnectionManager,
    pub instruments: Arc<Instruments>,
    pub days_1m: i64,
    pub days_1d: i64,
}

/// Binance silently stalls sometimes; reconnect when nothing arrives for this long.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

impl Live {
    pub async fn run(self) {
        let symbols: Vec<String> = self.instruments.keys().cloned().collect();
        let url = binance::stream_url(&self.ws_base, &symbols);
        let mut backoff = Duration::from_secs(1);
        loop {
            match proxy::connect(&url).await {
                Ok(ws) => {
                    tracing::info!(
                        streams = symbols.len() * binance::INTERVALS.len(),
                        "stream connected"
                    );
                    backoff = Duration::from_secs(1);
                    self.spawn_backfill();
                    if let Err(e) = self.consume(ws).await {
                        tracing::warn!(error = %e, "stream ended");
                    }
                }
                Err(e) => tracing::error!(error = %e, "stream connect failed"),
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(60));
        }
    }

    /// Subscribed first, then backfilled, so there is never a gap between history and live.
    fn spawn_backfill(&self) {
        let (rest, pool) = (self.rest.clone(), self.pool.clone());
        let insts: Vec<_> = self.instruments.values().cloned().collect();
        let (minute_days, day_days) = (self.days_1m, self.days_1d);
        tokio::spawn(
            async move { backfill::all(&rest, &pool, &insts, minute_days, day_days).await },
        );
    }

    async fn consume(&self, mut ws: proxy::Ws) -> Result<()> {
        let mut redis = self.redis.clone();
        loop {
            let msg = tokio::time::timeout(IDLE_TIMEOUT, ws.next())
                .await
                .map_err(|_| anyhow::anyhow!("idle for {IDLE_TIMEOUT:?}"))?;
            match msg {
                Some(Ok(Message::Text(text))) => match binance::parse_ws(&text) {
                    Ok(k) => self.handle(&mut redis, k).await,
                    Err(e) => tracing::debug!(error = %e, "ignored message"),
                },
                Some(Ok(Message::Close(frame))) => anyhow::bail!("closed by server: {frame:?}"),
                Some(Ok(_)) => {}
                Some(Err(e)) => return Err(e.into()),
                None => anyhow::bail!("stream ended"),
            }
        }
    }

    async fn handle(&self, redis: &mut ConnectionManager, k: LiveKline) {
        let Some(inst) = self.instruments.get(&k.symbol) else {
            return;
        };
        let table = match k.interval {
            "1m" => Some(Table::Minute),
            "1D" => Some(Table::Day),
            _ => None,
        };
        if let Some(table) = table
            && let Err(e) = store::upsert_bars(&self.pool, table, inst.id, &[k.bar]).await
        {
            tracing::error!(error = %e, ticker = %inst.ticker, "upsert failed");
        }
        let msg = BarMsg {
            op: "bar",
            ticker: &inst.ticker,
            interval: k.interval,
            closed: k.closed,
            bar: k.bar,
        };
        let payload = serde_json::to_string(&msg).unwrap_or_default();
        let published: redis::RedisResult<()> = redis::cmd("PUBLISH")
            .arg(channel(&inst.ticker, k.interval))
            .arg(payload)
            .query_async(redis)
            .await;
        if let Err(e) = published {
            tracing::warn!(error = %e, "redis publish failed");
        }
    }
}
