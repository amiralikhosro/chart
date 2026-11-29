use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{Context, Result};
use ingest::binance::Rest;
use ingest::live::Live;
use ingest::{EXCHANGE, Instrument, store};
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::EnvFilter;

const DEFAULT_SYMBOLS: &str = "BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,ADAUSDT,DOGEUSDT,AVAXUSDT";

fn env(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_owned())
}

fn env_num(key: &str, default: i64) -> i64 {
    std::env::var(key)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

#[tokio::main]
async fn main() -> Result<()> {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let pool = PgPoolOptions::new()
        .max_connections(8)
        .connect(&std::env::var("DATABASE_URL").context("DATABASE_URL")?)
        .await
        .context("connect postgres")?;
    sqlx::migrate!("../../infra/postgres/migrations")
        .run(&pool)
        .await
        .context("market migrations")?;

    let redis = redis::Client::open(env("REDIS_URL", "redis://localhost:6379"))?
        .get_connection_manager()
        .await
        .context("connect redis")?;

    let rest = Arc::new(Rest::new(&env(
        "BINANCE_REST_URL",
        "https://data-api.binance.vision",
    ))?);
    let symbols: Vec<String> = env("INGEST_SYMBOLS", DEFAULT_SYMBOLS)
        .split(',')
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty())
        .collect();

    let mut instruments = HashMap::new();
    for meta in rest.exchange_info(&symbols).await.context("exchangeInfo")? {
        let id = store::upsert_symbol(&pool, EXCHANGE, &meta).await?;
        let inst = Instrument {
            id,
            ticker: format!("{EXCHANGE}:{}", meta.symbol),
            symbol: meta.symbol,
        };
        instruments.insert(inst.symbol.clone(), inst);
    }
    tracing::info!(count = instruments.len(), "instruments registered");

    let live = Live {
        ws_base: env("BINANCE_WS_URL", "wss://data-stream.binance.vision"),
        rest,
        pool,
        redis,
        instruments: Arc::new(instruments),
        days_1m: env_num("BACKFILL_1M_DAYS", 90),
        days_1d: env_num("BACKFILL_1D_DAYS", 1500),
    };
    tokio::select! {
        () = live.run() => {}
        _ = tokio::signal::ctrl_c() => tracing::info!("shutting down"),
    }
    Ok(())
}
