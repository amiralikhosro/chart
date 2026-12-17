//! What the service picks up after a stop, against a real Postgres. Needs an empty scratch
//! database with `TimescaleDB`:
//!
//! `TEST_DATABASE_URL=postgres://… cargo test -p alerts -- --ignored`

use alerts::db;
use alerts::engine::{BarTick, Seen};
use sqlx::postgres::PgPoolOptions;
use sqlx::{AssertSqlSafe, PgPool};

async fn setup() -> PgPool {
    let url = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL");
    let pool = PgPoolOptions::new().connect(&url).await.unwrap();
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../apps/api/drizzle");
    let mut files: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .map(|f| f.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "sql"))
        .collect();
    files.sort();
    for f in files {
        let sql = std::fs::read_to_string(f).unwrap();
        sqlx::raw_sql(AssertSqlSafe(sql))
            .execute(&pool)
            .await
            .unwrap();
    }
    exec(
        &pool,
        r#"CREATE SCHEMA market;
           CREATE TABLE market.symbols (id int PRIMARY KEY, ticker text, asset_class text);
           CREATE TABLE market.bars_1m (symbol_id int, ts timestamptz, open float8, high float8,
             low float8, close float8, volume float8, PRIMARY KEY (symbol_id, ts));
           INSERT INTO market.symbols VALUES (1, 'X:Y', 'crypto'), (2, 'X:S', 'stock');
           INSERT INTO "user" (id, name, email) VALUES ('u', 'u', 'u@example.test')"#,
    )
    .await;
    pool
}

async fn exec(pool: &PgPool, sql: &str) {
    sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "needs TEST_DATABASE_URL"]
async fn picks_up_what_happened_meanwhile() {
    let pool = setup().await;

    // Seen last: minute 60 with a range of 9 to 11. It went on to 12, and two more followed.
    exec(
        &pool,
        "INSERT INTO market.bars_1m SELECT s, to_timestamp(t), 10, h, l, c, 1 FROM
           (VALUES (60, 12, 9, 10.5), (120, 11, 8, 9.5), (300, 20, 9, 19)) b(t, h, l, c),
           (VALUES (1), (2)) s(s)",
    )
    .await;
    let seen = Seen {
        bar: BarTick {
            time: 60,
            high: 11.0,
            low: 9.0,
            close: 10.0,
        },
        at: 70.0,
    };
    let range = async |until| {
        let moves = db::moves_since(&pool, &[("X:Y".into(), seen, until)])
            .await
            .unwrap();
        moves
            .first()
            .map(|(_, _, m)| (m.lo.to_bits(), m.hi.to_bits(), m.close.to_bits()))
    };
    let bits = |lo: f64, hi: f64, close: f64| Some((lo.to_bits(), hi.to_bits(), close.to_bits()));
    assert_eq!(range(None).await, bits(8.0, 20.0, 19.0));
    assert_eq!(range(Some(300)).await, bits(8.0, 12.0, 9.5));
    // Of the known minute only the new high counts, not the low from before.
    assert_eq!(range(Some(120)).await, bits(10.5, 12.0, 10.5));

    // Quiet minutes are flat bars where the market never closes, as on the chart.
    let times = async |ticker| {
        db::history(&pool, ticker, "1m", 360, 4)
            .await
            .unwrap()
            .time
            .len()
    };
    assert_eq!(times("X:Y").await, 5); // 60, 120, 180, 240, 300
    assert_eq!(times("X:S").await, 3);

    // A script that no longer compiles is paused with the reason.
    exec(
        &pool,
        "INSERT INTO alert (user_id, kind, ticker, interval, script_source, alert_index, webhook_secret)
         VALUES ('u', 'script', 'X:Y', '1m', 'indicator \"a\"\nalert(close > 1, \"m\")', 0, 's'),
                ('u', 'script', 'X:Y', '1m', 'nonsense(', 0, 's')",
    )
    .await;
    assert_eq!(db::load_scripts_all(&pool).await.unwrap().len(), 1);
    let (status, error): (String, String) =
        sqlx::query_as("SELECT status::text, error FROM alert WHERE error IS NOT NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(status, "paused");
    assert!(error.contains("does not compile (line 1"), "{error}");

    // Only a delivery without an outcome, old enough to be from the last run, is sent again.
    exec(
        &pool,
        "WITH a AS (
           INSERT INTO alert (user_id, ticker, condition, price, webhook_url, webhook_secret)
           VALUES ('u', 'X:Y', 'crossing', 1, 'https://example.test/', 's') RETURNING id)
         INSERT INTO alert_event (alert_id, user_id, ticker, price, message, fired_at, webhook_status)
         SELECT id, 'u', 'X:Y', 1, m, now() - age, status FROM a,
           (VALUES ('lost', interval '5 minutes', NULL::smallint), ('sent', '5 minutes', 200),
                   ('running', '5 seconds', NULL), ('old', '2 hours', NULL)) e(m, age, status)",
    )
    .await;
    let again = db::undelivered(&pool).await.unwrap();
    let messages: Vec<&str> = again.iter().map(|(_, _, e)| e.message.as_str()).collect();
    assert_eq!(messages, ["lost"]);
}
