use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{Context, Result};
use ingest::backfill::Backfiller;
use ingest::binance::Rest;
use ingest::live::Group;
use ingest::stats::StatsFeed;
use ingest::universe::{self, Tier};
use ingest::{EXCHANGE, Instrument, store};
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::EnvFilter;

/// Symbols per WebSocket connection (2 streams each; Binance allows 1024 per connection,
/// and the URL stays a few KB).
const GROUP_SIZE: usize = 100;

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
        .max_connections(16)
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
    let ws_base = env("BINANCE_WS_URL", "wss://data-stream.binance.vision");

    // Universe: an explicit INGEST_SYMBOLS list (all top tier), or the most traded USDT
    // pairs. Re-ranked on every start.
    let tickers = rest.tickers_24h().await.context("ticker/24hr")?;
    let max = usize::try_from(env_num("INGEST_MAX_SYMBOLS", 300)).unwrap_or(300);
    let top = usize::try_from(env_num("INGEST_TOP", 50)).unwrap_or(50);
    let selected = match std::env::var("INGEST_SYMBOLS") {
        Ok(list) if !list.trim().is_empty() => {
            let symbols: Vec<String> = list
                .split(',')
                .map(|s| s.trim().to_uppercase())
                .filter(|s| !s.is_empty())
                .collect();
            let metas = rest.exchange_info(&symbols).await.context("exchangeInfo")?;
            universe::select(metas, &tickers, usize::MAX, usize::MAX)
        }
        _ => universe::select(
            rest.universe().await.context("exchangeInfo")?,
            &tickers,
            max,
            top,
        ),
    };
    let days_top = env_num("BACKFILL_1M_DAYS", 30);
    let days_standard = env_num("BACKFILL_1M_DAYS_STANDARD", 7);

    let mut instruments = Vec::with_capacity(selected.len());
    let mut ids = HashMap::new();
    for (rank, (meta, tier)) in selected.iter().enumerate() {
        let rank = i32::try_from(rank + 1).unwrap_or(i32::MAX);
        let id = store::upsert_symbol(&pool, EXCHANGE, meta, *tier, rank).await?;
        ids.insert(meta.symbol.clone(), id);
        instruments.push(Instrument {
            id,
            ticker: format!("{EXCHANGE}:{}", meta.symbol),
            symbol: meta.symbol.clone(),
            minute_days: if *tier == Tier::Top {
                days_top
            } else {
                days_standard
            },
        });
    }
    let tracked: Vec<i32> = ids.values().copied().collect();
    let dropped = store::untrack_others(&pool, EXCHANGE, &tracked).await?;
    let snapshot: Vec<_> = tickers
        .iter()
        .filter_map(|(sym, s)| ids.get(sym).map(|&id| (id, *s)))
        .collect();
    store::upsert_stats(&pool, &snapshot).await?;
    tracing::info!(
        tracked = instruments.len(),
        top = selected.iter().filter(|(_, t)| *t == Tier::Top).count(),
        dropped,
        "universe registered"
    );

    let day_days = env_num("BACKFILL_1D_DAYS", 1500);
    let mut tasks = tokio::task::JoinSet::new();
    for (n, chunk) in instruments.chunks(GROUP_SIZE).enumerate() {
        let (backfiller, done) =
            Backfiller::new(rest.clone(), pool.clone(), chunk.to_vec(), day_days);
        let group = Group::new(
            format!("g{n}"),
            ws_base.clone(),
            pool.clone(),
            redis.clone(),
            backfiller,
            done,
        );
        tasks.spawn(group.run());
    }
    tasks.spawn(StatsFeed { ws_base, pool, ids }.run());

    tokio::select! {
        _ = tasks.join_next() => tracing::error!("a stream task exited"),
        _ = tokio::signal::ctrl_c() => tracing::info!("shutting down"),
    }
    Ok(())
}
