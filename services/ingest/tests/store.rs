//! Which version of a bar ends up stored. Needs an empty scratch database:
//!
//! `TEST_DATABASE_URL=postgres://… cargo test -p ingest -- --ignored`

use ingest::binance::Bar;
use ingest::store::{Table, Version, upsert_bars, upsert_bars_multi};
use sqlx::PgPool;

const fn bar(close: f64, volume: f64) -> Bar {
    Bar {
        time: 60,
        open: 1.0,
        high: 9.0,
        low: 1.0,
        close,
        volume,
    }
}

async fn stored(pool: &PgPool) -> (f64, f64) {
    sqlx::query_as("SELECT close, volume FROM market.bars_1m")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "needs TEST_DATABASE_URL"]
async fn a_finished_bar_replaces_an_inflated_snapshot_and_stays() {
    let url = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL");
    let pool = PgPool::connect(&url).await.unwrap();
    sqlx::raw_sql(
        "CREATE SCHEMA market;
         CREATE TABLE market.bars_1m (symbol_id int, ts timestamptz, open float8, high float8,
           low float8, close float8, volume float8, PRIMARY KEY (symbol_id, ts))",
    )
    .execute(&pool)
    .await
    .unwrap();
    let live = |b| {
        let pool = pool.clone();
        async move {
            upsert_bars_multi(&pool, Table::Minute, &[(1, b)], Version::Open)
                .await
                .unwrap();
        }
    };

    live(bar(5.0, 10.5)).await;
    // Older snapshot (less volume): ignored.
    live(bar(4.0, 8.0)).await;
    assert_eq!(stored(&pool).await, (5.0, 10.5));
    // The venue's final bar has less volume than our inflated one, and wins.
    upsert_bars(&pool, Table::Minute, 1, &[bar(6.0, 10.0)], Version::Settled)
        .await
        .unwrap();
    assert_eq!(stored(&pool).await, (6.0, 10.0));
    // A late snapshot does not undo it.
    live(bar(5.0, 9.9)).await;
    assert_eq!(stored(&pool).await, (6.0, 10.0));

    // A spot symbol's day is rebuilt from its minutes once they have all its volume.
    sqlx::raw_sql("CREATE TABLE market.bars_1d (LIKE market.bars_1m INCLUDING ALL)")
        .execute(&pool)
        .await
        .unwrap();
    let day = async || -> (f64, f64) {
        ingest::store::day_from_minutes(&pool, 2, 0).await.unwrap();
        sqlx::query_as("SELECT close, volume FROM market.bars_1d")
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    let before = Bar {
        time: 0,
        ..bar(3.0, 25.0)
    };
    upsert_bars(&pool, Table::Day, 2, &[before], Version::Open)
        .await
        .unwrap();
    for (time, volume, expected) in [
        (3600, 20.0, (3.0, 25.0)), // minutes still missing
        (7200, 10.0, (5.0, 30.0)),
    ] {
        let minute = Bar {
            time,
            ..bar(5.0, volume)
        };
        upsert_bars(&pool, Table::Minute, 2, &[minute], Version::Settled)
            .await
            .unwrap();
        assert_eq!(day().await, expected);
    }
}
