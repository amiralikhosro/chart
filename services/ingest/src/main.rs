use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use ingest::backfill::Backfiller;
use ingest::binance::Rest;
use ingest::live::Group;
use ingest::outage::Publisher;
use ingest::stats::{self, PolledStats, StatsFeed, TickerStream};
use ingest::trades::TradeFeed;
use ingest::universe::{self, Tier};
use ingest::venue::Venue;
use ingest::{Instrument, store};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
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

/// The venues to follow.
fn venues() -> Vec<Venue> {
    env(
        "INGEST_VENUES",
        "binance,lbank,bybit,okx,binance-perp,bybit-perp,okx-perp,lbank-perp,coinbase,kraken,yahoo,dukascopy",
    )
    .split(',')
    .filter_map(|v| {
        let parsed = Venue::parse(v);
        if parsed.is_none() && !v.trim().is_empty() {
            tracing::warn!(venue = v, "unknown venue ignored");
        }
        parsed
    })
    .collect()
}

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
async fn main() -> Result<()> {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let pool = PgPoolOptions::new()
        .max_connections(16)
        .connect_with(
            std::env::var("DATABASE_URL")
                .context("DATABASE_URL")?
                .parse::<PgConnectOptions>()?
                // Don't wait for the disk on every batch. A crash of Postgres itself can lose
                // the last fraction of a second, in order: progress is never ahead of the bars,
                // and the backfill fetches them again.
                .options([("synchronous_commit", "off")]),
        )
        .await
        .context("connect postgres")?;
    sqlx::migrate!("../../infra/postgres/migrations")
        .run(&pool)
        .await
        .context("market migrations")?;

    // The live loops' own connections, so a backfill can't hold them up; and they give up soon,
    // because what waits for them stops reading its socket.
    let live_pool = PgPoolOptions::new()
        .max_connections(8)
        .acquire_timeout(Duration::from_secs(2))
        .connect_with((*pool.connect_options()).clone())
        .await
        .context("connect postgres")?;

    let redis = redis::Client::open(env("REDIS_URL", "redis://localhost:6379"))?
        .get_connection_manager_with_config(Publisher::config())
        .await
        .map(Publisher::new)
        .context("connect redis")?;

    let venues = venues();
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
        let live_pool = live_pool.clone();
        let redis = redis.clone();
        let deep_bases = deep_bases.clone();
        supervisors.spawn(async move {
            let mut backoff = Duration::from_secs(5);
            loop {
                let mut tasks = tokio::task::JoinSet::new();
                match start_venue(
                    venue,
                    &pool,
                    &live_pool,
                    &redis,
                    &mut tasks,
                    days_top,
                    days_standard,
                    day_days,
                    &deep_bases,
                )
                .await
                {
                    Ok(universe) => {
                        tracing::info!(
                            venue = venue.key(),
                            tracked = universe.symbols.len(),
                            "venue started"
                        );
                        backoff = Duration::from_secs(5);
                        // Drive stream/stats tasks; if any exit, restart the whole venue.
                        tokio::select! {
                            _ = tasks.join_next() => tracing::error!(
                                venue = venue.key(),
                                "a stream task exited; restarting venue"
                            ),
                            () = universe_changed(venue, &universe) => {}
                        }
                        tasks.abort_all();
                        while tasks.join_next().await.is_some() {}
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
        () = shutdown_signal() => tracing::info!("shutting down"),
    }
    Ok(())
}

/// The venue's tracked symbols with tiers: an `INGEST_SYMBOLS_<VENUE>` pin, else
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
    let Some(pins) = pinned(venue) else {
        let metas = venue.universe(rest).await.context("universe")?;
        return Ok(universe::select(metas, tickers, max, top));
    };
    // An explicit list: all top tier.
    let metas = if venue == Venue::Binance {
        rest.exchange_info(&pins).await.context("exchangeInfo")?
    } else {
        let mut metas = venue.universe(rest).await.context("universe")?;
        metas.retain(|m| pins.contains(&m.symbol));
        metas
    };
    for missing in pins
        .iter()
        .filter(|p| !metas.iter().any(|m| m.symbol == **p))
    {
        tracing::warn!(
            venue = venue.key(),
            symbol = missing,
            "pinned symbol not listed"
        );
    }
    Ok(universe::select(metas, tickers, usize::MAX, usize::MAX))
}

/// The symbols `INGEST_SYMBOLS_<VENUE>` limits a venue to (`INGEST_SYMBOLS` is Binance spot's).
fn pinned(venue: Venue) -> Option<Vec<String>> {
    let list = |key: &str| parse_pins(venue, &std::env::var(key).ok()?);
    list(&format!("INGEST_SYMBOLS_{}", venue.key())).or_else(|| {
        (venue == Venue::Binance)
            .then(|| list("INGEST_SYMBOLS"))
            .flatten()
    })
}

/// `btcusdt, SOLUSDT` as our symbols; perpetuals may be written without their `.P`.
fn parse_pins(venue: Venue, list: &str) -> Option<Vec<String>> {
    let pins: Vec<String> = list
        .split(',')
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty())
        .map(|s| {
            if s.ends_with(venue.suffix()) {
                s
            } else {
                s + venue.suffix()
            }
        })
        .collect();
    (!pins.is_empty()).then_some(pins)
}

/// Base asset of a venue symbol (`BTCUSDT` / `GOLDUSDT.P` → `BTC` / `GOLD`).
fn base_of(symbol: &str) -> &str {
    let s = symbol.strip_suffix(".P").unwrap_or(symbol);
    s.strip_suffix(universe::QUOTE)
        .or_else(|| s.strip_suffix("USD"))
        .unwrap_or(s)
}

fn listing(venue: Venue, meta: &ingest::binance::SymbolMeta) -> (&str, &str, &str) {
    let exchange = if meta.exchange.is_empty() {
        venue.exchange()
    } else {
        meta.exchange.as_str()
    };
    let timezone = if meta.timezone.is_empty() {
        venue.timezone()
    } else {
        meta.timezone.as_str()
    };
    let asset_class = if meta.asset_class.is_empty() {
        venue.asset_class()
    } else {
        meta.asset_class.as_str()
    };
    (exchange, timezone, asset_class)
}

fn minute_days(venue: Venue, tier: Tier, deep: bool, top: i64, standard: i64) -> i64 {
    if venue == Venue::Yahoo {
        7
    } else if tier == Tier::Top || deep {
        top
    } else {
        standard
    }
}

/// What a venue was started with.
struct Universe {
    symbols: HashSet<String>,
    /// From the database, since the venue's REST did not answer.
    cached: bool,
}

/// Coins get listed and delisted.
const CHECK_UNIVERSE: Duration = Duration::from_hours(24);
/// Stored symbols lack details (OKX contract sizes, without which there are no 1s bars).
const CHECK_CACHED_UNIVERSE: Duration = Duration::from_secs(600);

/// Returns when the venue should be started again with other symbols.
async fn universe_changed(venue: Venue, started: &Universe) {
    loop {
        tokio::time::sleep(if started.cached {
            CHECK_CACHED_UNIVERSE
        } else {
            CHECK_UNIVERSE
        })
        .await;
        let now = match Rest::new(&venue.rest_base()) {
            Ok(rest) => load_rest_universe(venue, &rest.paced(venue.pace())).await,
            Err(e) => Err(e),
        };
        let symbols: HashSet<String> = match now {
            Ok((_, selected)) => selected.into_iter().map(|(m, _)| m.symbol).collect(),
            Err(e) => {
                tracing::debug!(
                    venue = venue.key(),
                    error = format!("{e:#}"),
                    "symbol list not checked"
                );
                continue;
            }
        };
        if started.cached || symbols != started.symbols {
            tracing::info!(
                venue = venue.key(),
                new = symbols.difference(&started.symbols).count(),
                gone = started.symbols.difference(&symbols).count(),
                "symbol list changed; restarting venue"
            );
            return;
        }
    }
}

/// Registers a venue's universe and spawns its stream groups and stats feed.
#[allow(clippy::too_many_arguments)]
async fn start_venue(
    venue: Venue,
    pool: &sqlx::PgPool,
    live_pool: &sqlx::PgPool,
    redis: &Publisher,
    tasks: &mut tokio::task::JoinSet<()>,
    days_top: i64,
    days_standard: i64,
    day_days: i64,
    deep_bases: &std::collections::HashSet<String>,
) -> Result<Universe> {
    let rest = Arc::new(Rest::new(&venue.rest_base())?.paced(venue.pace()));
    let trade_limit = trade_stream_limit(venue);
    let listed = load_rest_universe(venue, &rest).await;
    let cached = listed.is_err();
    let (instruments, ids) = match listed {
        Ok((tickers, selected)) => {
            register_rest(
                venue,
                pool,
                &selected,
                &tickers,
                trade_limit,
                days_top,
                days_standard,
                deep_bases,
            )
            .await?
        }
        Err(e) => {
            register_cached(
                venue,
                pool,
                e,
                trade_limit,
                days_top,
                days_standard,
                deep_bases,
            )
            .await?
        }
    };

    for (n, chunk) in deal(&instruments, venue.group_size())
        .into_iter()
        .enumerate()
    {
        let (backfiller, done) = Backfiller::new(rest.clone(), pool.clone(), chunk, day_days);
        let group = Group::new(
            format!("{}-{n}", venue.key().to_lowercase()),
            venue,
            live_pool.clone(),
            redis.clone(),
            rest.clone(),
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
    if venue == Venue::Dukascopy {
        tasks.spawn(ingest::dukascopy::run_seconds(
            rest.clone(),
            pool.clone(),
            instruments.clone(),
        ));
    }
    if venue == Venue::BinancePerp {
        tasks.spawn(ingest::archive::run(pool.clone(), instruments.clone()));
    }
    if venue.separate_trades() {
        let traded: Vec<Instrument> = instruments.iter().filter(|i| i.trades).cloned().collect();
        for (n, chunk) in deal(&traded, venue.trade_group_size())
            .into_iter()
            .enumerate()
        {
            let feed = TradeFeed::new(
                format!("{}-trades-{n}", venue.key().to_lowercase()),
                venue,
                live_pool.clone(),
                redis.clone(),
                &chunk,
            );
            let delay = Duration::from_millis(150 + 300 * u64::try_from(n).unwrap_or(0));
            tasks.spawn(async move {
                tokio::time::sleep(delay).await;
                feed.run().await;
            });
        }
    }
    spawn_stats(venue, rest, pool, ids, &instruments, tasks);
    Ok(Universe {
        symbols: instruments.into_iter().map(|i| i.symbol).collect(),
        cached,
    })
}

/// Keeps the venue's 24h stats (and funding) fresh.
fn spawn_stats(
    venue: Venue,
    rest: Arc<Rest>,
    pool: &sqlx::PgPool,
    ids: HashMap<String, i32>,
    instruments: &[Instrument],
    tasks: &mut tokio::task::JoinSet<()>,
) {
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
    } else if venue == Venue::Dukascopy {
        tasks.spawn(stats::run_stored(pool.clone(), ids.into_values().collect()));
    } else if TickerStream::serves(venue) {
        tasks.spawn(
            TickerStream {
                venue,
                pool: pool.clone(),
                ids,
                natives: instruments.iter().map(|i| i.native.clone()).collect(),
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
}

/// Every symbol by default: 1s bars exist only where trades are followed.
/// `INGEST_TRADE_STREAMS_<VENUE>` caps it to the N most traded.
fn trade_stream_limit(venue: Venue) -> usize {
    if !venue.trade_streams() {
        return 0;
    }
    std::env::var(format!("INGEST_TRADE_STREAMS_{}", venue.key()))
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .unwrap_or(usize::MAX)
}

async fn load_rest_universe(
    venue: Venue,
    rest: &Rest,
) -> Result<(
    Vec<(String, universe::Stats)>,
    Vec<(ingest::binance::SymbolMeta, universe::Tier)>,
)> {
    let tickers = venue.tickers(rest).await.context("tickers")?;
    let selected = select_universe(venue, rest, &tickers).await?;
    Ok((tickers, selected))
}

fn follows_trades(
    venue: Venue,
    index: usize,
    trade_limit: usize,
    symbol: &str,
    deep_bases: &std::collections::HashSet<String>,
) -> bool {
    venue.trade_streams() && (index < trade_limit || deep_bases.contains(base_of(symbol)))
}

#[allow(clippy::too_many_arguments)]
async fn register_rest(
    venue: Venue,
    pool: &sqlx::PgPool,
    selected: &[(ingest::binance::SymbolMeta, universe::Tier)],
    tickers: &[(String, universe::Stats)],
    trade_limit: usize,
    days_top: i64,
    days_standard: i64,
    deep_bases: &std::collections::HashSet<String>,
) -> Result<(Vec<Instrument>, HashMap<String, i32>)> {
    let mut instruments = Vec::with_capacity(selected.len());
    let mut ids = HashMap::new();
    for (index, (meta, tier)) in selected.iter().enumerate() {
        let rank = i32::try_from(index + 1).unwrap_or(i32::MAX);
        let (exchange, timezone, asset_class) = listing(venue, meta);
        let id =
            store::upsert_symbol(pool, exchange, meta, *tier, rank, timezone, asset_class).await?;
        ids.insert(meta.symbol.clone(), id);
        let deep = deep_bases.contains(base_of(&meta.symbol));
        instruments.push(Instrument {
            // Deep bases (BTC/gold/…) always follow trades so their 1s charts fill.
            trades: follows_trades(venue, index, trade_limit, &meta.symbol, deep_bases),
            contract: meta.contract,
            id,
            ticker: format!("{exchange}:{}", meta.symbol),
            symbol: meta.symbol.clone(),
            native: meta.native.clone(),
            venue,
            // Deep bases (BTC/AAVE/XLM/gold) always get ≥1 month of 1m, spot and perp.
            // Yahoo only keeps about a week of 1-minute bars.
            minute_days: minute_days(venue, *tier, deep, days_top, days_standard),
        });
    }
    let tracked: Vec<i32> = ids.values().copied().collect();
    let dropped = if venue == Venue::Yahoo {
        store::untrack_exchanges(pool, ingest::providers::LISTED_EXCHANGES, &tracked).await?
    } else {
        store::untrack_others(pool, venue.exchange(), venue.asset_class(), &tracked).await?
    };
    let snapshot: Vec<_> = tickers
        .iter()
        .filter_map(|(sym, s)| ids.get(sym).map(|&id| (id, *s)))
        .collect();
    store::upsert_stats(pool, &snapshot).await?;
    if dropped > 0 {
        tracing::info!(venue = venue.key(), dropped, "symbols left the universe");
    }
    Ok((instruments, ids))
}

/// REST geo-blocks (Bybit 403, Binance futures 451) must not keep the venue down: the
/// public WebSocket is often still reachable, and 1s bars only exist while those
/// trade streams run.
async fn register_cached(
    venue: Venue,
    pool: &sqlx::PgPool,
    rest_err: anyhow::Error,
    trade_limit: usize,
    days_top: i64,
    days_standard: i64,
    deep_bases: &std::collections::HashSet<String>,
) -> Result<(Vec<Instrument>, HashMap<String, i32>)> {
    let pins = pinned(venue);
    if let Some(pins) = &pins {
        let tickers: Vec<String> = pins
            .iter()
            .map(|p| format!("{}:{p}", venue.exchange()))
            .collect();
        store::track(pool, &tickers).await?;
    }
    let mut cached = store::load_tracked(pool, venue).await?;
    // The others stay tracked: without the venue's list they could not be found again.
    if let Some(pins) = &pins {
        cached.retain(|row| pins.iter().any(|p| p == row.symbol()));
    }
    if cached.is_empty() {
        return Err(rest_err);
    }
    tracing::warn!(
        venue = venue.key(),
        error = format!("{rest_err:#}"),
        tracked = cached.len(),
        "REST universe unavailable; streaming last tracked symbols"
    );
    let mut instruments = Vec::with_capacity(cached.len());
    let mut ids = HashMap::new();
    for (index, row) in cached.iter().enumerate() {
        let symbol = row.symbol().to_owned();
        ids.insert(symbol.clone(), row.id);
        let deep = deep_bases.contains(base_of(&symbol));
        instruments.push(Instrument {
            // OKX swap trades are in contracts, whose size only the REST universe knows.
            trades: venue != Venue::OkxPerp
                && follows_trades(venue, index, trade_limit, &symbol, deep_bases),
            contract: 1.0,
            id: row.id,
            ticker: row.ticker.clone(),
            native: venue.stream_native(&symbol, &row.base, &row.quote),
            symbol,
            venue,
            minute_days: minute_days(venue, row.tier, deep, days_top, days_standard),
        });
    }
    Ok((instruments, ids))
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
        assert_eq!(base_of("BTCUSD"), "BTC");
        assert_eq!(base_of("ETHUSD.P"), "ETH");
    }

    #[test]
    fn pins_are_written_as_our_symbols() {
        let pins = |venue, list| parse_pins(venue, list).unwrap_or_default();
        assert_eq!(
            pins(Venue::Lbank, "btcusdt, SOLUSDT,"),
            ["BTCUSDT", "SOLUSDT"]
        );
        assert_eq!(
            pins(Venue::LbankPerp, "GOLDUSDT,BTCUSDT.P"),
            ["GOLDUSDT.P", "BTCUSDT.P"]
        );
        assert_eq!(parse_pins(Venue::Lbank, " , "), None);
    }

    #[test]
    fn groups_mix_liquid_and_quiet_symbols() {
        let insts: Vec<Instrument> = (0..7)
            .map(|i| Instrument {
                trades: false,
                contract: 1.0,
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
