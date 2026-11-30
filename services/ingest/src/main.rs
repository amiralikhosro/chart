use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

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
        "binance,lbank,bybit,okx,binance-perp,bybit-perp,okx-perp,lbank-perp",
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
    // ~Jan 2020 → now: daily/weekly/monthly history (1W/1M are derived from 1D).
    let day_days = env_num("BACKFILL_1D_DAYS", 2600);
    // Bases that always get top-tier 1m depth (≥1 month) even when volume-ranked standard.
    let deep_bases: std::collections::HashSet<String> =
        env("BACKFILL_DEEP_BASES", "BTC,AAVE,XLM,GOLD,UGOLD")
            .split(',')
            .map(|s| s.trim().to_uppercase())
            .filter(|s| !s.is_empty())
            .collect();
    let mut supervisors = tokio::task::JoinSet::new();

    // Each venue runs under its own supervisor: geo/proxy failures retry with backoff so
    // bringing HTTPS_PROXY (or a v2ray node) online does not require restarting ingest.
    for venue in venues {
        let pool = pool.clone();
        let redis = redis.clone();
        let deep_bases = deep_bases.clone();
        supervisors.spawn(async move {
            let mut backoff = Duration::from_secs(5);
            loop {
                let mut tasks = tokio::task::JoinSet::new();
                match start_venue(
                    venue,
                    &pool,
                    &redis,
                    &mut tasks,
                    days_top,
                    days_standard,
                    day_days,
                    &deep_bases,
                )
                .await
                {
                    Ok(n) => {
                        tracing::info!(venue = venue.key(), tracked = n, "venue started");
                        backoff = Duration::from_secs(5);
                        // Drive stream/stats tasks; if any exit, restart the whole venue.
                        if tasks.join_next().await.is_some() {
                            tracing::error!(
                                venue = venue.key(),
                                "a stream task exited; restarting venue"
                            );
                            tasks.abort_all();
                            while tasks.join_next().await.is_some() {}
                        }
                    }
                    Err(e) => {
                        tracing::error!(
                            venue = venue.key(),
                            error = format!("{e:#}"),
                            retry_secs = backoff.as_secs(),
                            "venue failed to start"
                        );
                        tokio::time::sleep(backoff).await;
                        backoff = (backoff * 2).min(Duration::from_secs(120));
                    }
                }
            }
        });
    }

    tokio::select! {
        _ = supervisors.join_next() => tracing::error!("a venue supervisor exited"),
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
    // Unbounded defaults are `usize::MAX`: read sizes as usize, never through i64.
    let parse = |k: &str| {
        std::env::var(k)
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
    };
    let size = |key: &str, d: usize| {
        let fallback = if venue == Venue::Binance {
            parse(key).unwrap_or(d)
        } else {
            d
        };
        parse(&format!("{key}_{}", venue.key())).unwrap_or(fallback)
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

/// Base asset of a venue symbol (`BTCUSDT` / `GOLDUSDT.P` → `BTC` / `GOLD`).
fn base_of(symbol: &str) -> &str {
    let s = symbol.strip_suffix(".P").unwrap_or(symbol);
    s.strip_suffix(universe::QUOTE).unwrap_or(s)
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
    deep_bases: &std::collections::HashSet<String>,
) -> Result<usize> {
    let exchange = venue.exchange();
    let rest = Arc::new(Rest::new(&venue.rest_base())?.paced(venue.pace()));
    let tickers = venue.tickers(&rest).await.context("tickers")?;
    let selected = select_universe(venue, &rest, &tickers).await?;

    let mut instruments = Vec::with_capacity(selected.len());
    let mut ids = HashMap::new();
    // Trade streams for the most liquid symbols (`INGEST_TRADE_STREAMS_<VENUE>`, default 150).
    let trade_limit = if venue.trade_streams() {
        std::env::var(format!("INGEST_TRADE_STREAMS_{}", venue.key()))
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(150)
    } else {
        0
    };
    for (index, (meta, tier)) in selected.iter().enumerate() {
        let rank = i32::try_from(index + 1).unwrap_or(i32::MAX);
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
        let deep = deep_bases.contains(base_of(&meta.symbol));
        instruments.push(Instrument {
            // Deep bases (BTC/gold/…) always follow trades so their 1s charts fill.
            trades: venue.trade_streams() && (index < trade_limit || deep),
            id,
            ticker: format!("{exchange}:{}", meta.symbol),
            symbol: meta.symbol.clone(),
            native: meta.native.clone(),
            venue,
            // Deep bases (BTC/AAVE/XLM/gold) always get ≥1 month of 1m, spot and perp.
            minute_days: if *tier == Tier::Top || deep {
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

    for (n, chunk) in deal(&instruments, venue.group_size())
        .into_iter()
        .enumerate()
    {
        let (backfiller, done) = Backfiller::new(rest.clone(), pool.clone(), chunk, day_days);
        let group = Group::new(
            format!("{}-{n}", venue.key().to_lowercase()),
            venue,
            pool.clone(),
            redis.clone(),
            backfiller,
            done,
        );
        // Staggered: venues (LBank) refuse a burst of simultaneous TLS handshakes.
        let delay = std::time::Duration::from_millis(300 * u64::try_from(n).unwrap_or(0));
        tasks.spawn(async move {
            tokio::time::sleep(delay).await;
            group.run().await;
        });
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

/// Splits volume-ranked instruments into groups of at most `size`, dealt round-robin so every
/// connection carries some liquid symbols: a group of only dead pairs can go quiet past the
/// idle timeout on venues that never answer client pings (`LBank` spot).
fn deal(instruments: &[Instrument], size: usize) -> Vec<Vec<Instrument>> {
    let groups = instruments.len().div_ceil(size.max(1));
    let mut out = vec![Vec::new(); groups];
    for (i, inst) in instruments.iter().enumerate() {
        out[i % groups].push(inst.clone());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_of_strips_quote_and_perp_suffix() {
        assert_eq!(base_of("BTCUSDT"), "BTC");
        assert_eq!(base_of("GOLDUSDT.P"), "GOLD");
        assert_eq!(base_of("AAVEUSDT.P"), "AAVE");
        assert_eq!(base_of("UGOLDUSDT"), "UGOLD");
    }

    #[test]
    fn groups_mix_liquid_and_quiet_symbols() {
        let insts: Vec<Instrument> = (0..7)
            .map(|i| Instrument {
                trades: false,
                id: i,
                ticker: format!("X:S{i}"),
                symbol: format!("S{i}"),
                native: format!("S{i}"),
                venue: Venue::Lbank,
                minute_days: 7,
            })
            .collect();
        let ids: Vec<Vec<i32>> = deal(&insts, 3)
            .iter()
            .map(|g| g.iter().map(|i| i.id).collect())
            .collect();
        assert_eq!(ids, vec![vec![0, 3, 6], vec![1, 4], vec![2, 5]]);
        assert!(deal(&[], 50).is_empty());
    }
}
