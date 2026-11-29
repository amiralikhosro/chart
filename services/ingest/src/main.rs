use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{Context, Result};
use ingest::backfill::Backfiller;
use ingest::binance::Rest;
use ingest::live::Group;
use ingest::stats::{PolledStats, StatsFeed};
use ingest::universe::{self, Tier};
use ingest::venue::Venue;
use ingest::{Instrument, store};
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::EnvFilter;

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

    let venues: Vec<Venue> = env(
        "INGEST_VENUES",
        "binance,lbank,bybit,okx,binance-perp,bybit-perp,okx-perp",
    )
    .split(',')
    .filter_map(|v| {
        let parsed = Venue::parse(v);
        if parsed.is_none() && !v.trim().is_empty() {
            tracing::warn!(venue = v, "unknown venue ignored");
        }
        parsed
    })
    .collect();
    let days_top = env_num("BACKFILL_1M_DAYS", 30);
    let days_standard = env_num("BACKFILL_1M_DAYS_STANDARD", 7);
    let day_days = env_num("BACKFILL_1D_DAYS", 1500);
    let mut tasks = tokio::task::JoinSet::new();

    for venue in venues {
        // One venue failing to start (network, API change) must not stop the others.
        match start_venue(
            venue,
            &pool,
            &redis,
            &mut tasks,
            days_top,
            days_standard,
            day_days,
        )
        .await
        {
            Ok(n) => tracing::info!(venue = venue.key(), tracked = n, "venue started"),
            Err(e) => {
                tracing::error!(venue = venue.key(), error = %e, "venue failed to start");
            }
        }
    }

    tokio::select! {
        _ = tasks.join_next() => tracing::error!("a stream task exited"),
        _ = tokio::signal::ctrl_c() => tracing::info!("shutting down"),
    }
    Ok(())
}

/// The venue's tracked symbols with tiers: an `INGEST_SYMBOLS` pin (Binance spot only), else
/// the top by volume, sized by `INGEST_MAX_SYMBOLS[_<VENUE>]` / `INGEST_TOP[_<VENUE>]`.
async fn select_universe(
    venue: Venue,
    rest: &Rest,
    tickers: &[(String, universe::Stats)],
) -> Result<Vec<(ingest::binance::SymbolMeta, Tier)>> {
    let (max_default, top_default) = venue.default_sizes();
    let size = |key: &str, d: usize| {
        let venue_key = format!("{key}_{}", venue.key());
        let fallback = if venue == Venue::Binance {
            env_num(key, i64::try_from(d).unwrap_or(0))
        } else {
            i64::try_from(d).unwrap_or(0)
        };
        usize::try_from(env_num(&venue_key, fallback)).unwrap_or(d)
    };
    let (max, top) = (
        size("INGEST_MAX_SYMBOLS", max_default),
        size("INGEST_TOP", top_default),
    );
    Ok(match std::env::var("INGEST_SYMBOLS") {
        // An explicit list pins Binance's symbols (all top tier).
        Ok(list) if venue == Venue::Binance && !list.trim().is_empty() => {
            let symbols: Vec<String> = list
                .split(',')
                .map(|s| s.trim().to_uppercase())
                .filter(|s| !s.is_empty())
                .collect();
            let metas = rest.exchange_info(&symbols).await.context("exchangeInfo")?;
            universe::select(metas, tickers, usize::MAX, usize::MAX)
        }
        _ => universe::select(
            venue.universe(rest).await.context("universe")?,
            tickers,
            max,
            top,
        ),
    })
}

/// Registers a venue's universe and spawns its stream groups and stats feed.
#[allow(clippy::too_many_arguments)]
async fn start_venue(
    venue: Venue,
    pool: &sqlx::PgPool,
    redis: &redis::aio::ConnectionManager,
    tasks: &mut tokio::task::JoinSet<()>,
    days_top: i64,
    days_standard: i64,
    day_days: i64,
) -> Result<usize> {
    let exchange = venue.exchange();
    let rest = Arc::new(Rest::new(&venue.rest_base())?.paced(venue.pace()));
    let tickers = venue.tickers(&rest).await.context("tickers")?;
    let selected = select_universe(venue, &rest, &tickers).await?;

    let mut instruments = Vec::with_capacity(selected.len());
    let mut ids = HashMap::new();
    for (rank, (meta, tier)) in selected.iter().enumerate() {
        let rank = i32::try_from(rank + 1).unwrap_or(i32::MAX);
        let id = store::upsert_symbol(
            pool,
            exchange,
            meta,
            *tier,
            rank,
            venue.timezone(),
            venue.asset_class(),
        )
        .await?;
        ids.insert(meta.symbol.clone(), id);
        instruments.push(Instrument {
            id,
            ticker: format!("{exchange}:{}", meta.symbol),
            symbol: meta.symbol.clone(),
            native: meta.native.clone(),
            venue,
            minute_days: if *tier == Tier::Top {
                days_top
            } else {
                days_standard
            },
        });
    }
    let tracked: Vec<i32> = ids.values().copied().collect();
    let dropped = store::untrack_others(pool, exchange, venue.asset_class(), &tracked).await?;
    let snapshot: Vec<_> = tickers
        .iter()
        .filter_map(|(sym, s)| ids.get(sym).map(|&id| (id, *s)))
        .collect();
    store::upsert_stats(pool, &snapshot).await?;
    if dropped > 0 {
        tracing::info!(venue = venue.key(), dropped, "symbols left the universe");
    }

    for (n, chunk) in instruments.chunks(venue.group_size()).enumerate() {
        let (backfiller, done) =
            Backfiller::new(rest.clone(), pool.clone(), chunk.to_vec(), day_days);
        let group = Group::new(
            format!("{}-{n}", venue.key().to_lowercase()),
            venue,
            pool.clone(),
            redis.clone(),
            backfiller,
            done,
        );
        tasks.spawn(group.run());
    }
    if venue == Venue::Binance {
        let ws_base = env("BINANCE_WS_URL", "wss://data-stream.binance.vision");
        tasks.spawn(
            StatsFeed {
                ws_base,
                pool: pool.clone(),
                ids,
            }
            .run(),
        );
    } else {
        tasks.spawn(
            PolledStats {
                venue,
                rest,
                pool: pool.clone(),
                ids,
            }
            .run(),
        );
    }
    Ok(instruments.len())
}
