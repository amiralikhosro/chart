//! The fill transaction against a real Postgres. Needs an empty scratch database:
//!
//! `TEST_DATABASE_URL=postgres://… cargo test -p broker -- --ignored`

use broker::db;
use broker::engine::Order;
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
    sqlx::raw_sql(
        r#"INSERT INTO "user" (id, name, email) VALUES ('u', 'u', 'u@example.test');
           INSERT INTO paper_account (user_id, balance, initial_balance, fee_rate)
           VALUES ('u', 100000, 100000, 0.001)"#,
    )
    .execute(&pool)
    .await
    .unwrap();
    pool
}

/// Places an open order and returns it as the broker loads it.
async fn place(pool: &PgPool, cols: &str, values: &str) -> Order {
    let sql = format!(
        "INSERT INTO paper_order (account_id, ticker, side, type, qty{cols})
         SELECT id, 'X:AUSDT', {values} FROM paper_account RETURNING id::text"
    );
    let id: String = sqlx::query_scalar(AssertSqlSafe(sql))
        .fetch_one(pool)
        .await
        .unwrap();
    let all = db::load_all(pool).await.unwrap();
    all.into_iter()
        .flat_map(|(_, o)| o)
        .find(|o| o.id == id)
        .unwrap()
}

async fn position(pool: &PgPool) -> Option<f64> {
    sqlx::query_scalar("SELECT qty FROM paper_position")
        .fetch_optional(pool)
        .await
        .unwrap()
}

async fn open_orders(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM paper_order WHERE status = 'open'")
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn balance(pool: &PgPool) -> f64 {
    sqlx::query_scalar("SELECT balance FROM paper_account")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "needs TEST_DATABASE_URL"]
async fn fills_book_money_once_and_leave_no_stale_brackets() {
    let pool = setup().await;

    // Buy 1 @ 100 with a bracket: 0.1 fee, two reduce-only children.
    let buy = place(
        &pool,
        ", take_profit, stop_loss",
        "'buy', 'market', 1, 120, 90",
    )
    .await;
    // Two broker passes at once still fill it once.
    let (a, b) = tokio::join!(db::fill(&pool, &buy, 100.0), db::fill(&pool, &buy, 100.0));
    assert_eq!(
        usize::from(a.unwrap().is_some()) + usize::from(b.unwrap().is_some()),
        1
    );
    assert_eq!(position(&pool).await, Some(1.0));
    assert!((balance(&pool).await - 99_999.9).abs() < 1e-6);
    assert_eq!(open_orders(&pool).await, 2);

    // Selling 3 @ 110 flips to short 2: +10 realized, 0.33 fee, the long's bracket is void.
    let sell = place(&pool, "", "'sell', 'market', 3").await;
    db::fill(&pool, &sell, 110.0).await.unwrap().unwrap();
    assert_eq!(position(&pool).await, Some(-2.0));
    assert!((balance(&pool).await - 100_009.57).abs() < 1e-6);
    assert_eq!(open_orders(&pool).await, 0);

    // Repriced between trigger and fill: the old trigger must not fill it.
    let limit = place(&pool, ", limit_price", "'buy', 'limit', 2, 100").await;
    sqlx::query("UPDATE paper_order SET limit_price = 90 WHERE id = $1::uuid")
        .bind(&limit.id)
        .execute(&pool)
        .await
        .unwrap();
    assert!(db::fill(&pool, &limit, 100.0).await.unwrap().is_none());
    assert_eq!(open_orders(&pool).await, 1);
    let moved = Order {
        price: 90.0,
        ..limit
    };
    db::fill(&pool, &moved, 90.0).await.unwrap().unwrap();
    // Short 2 from 110 bought back at 90: +40, 0.18 fee, flat.
    assert_eq!(position(&pool).await, None);
    assert!((balance(&pool).await - 100_049.39).abs() < 1e-6);

    // Closing with an order that carries a bracket leaves nothing behind that could close part
    // of a later position.
    let open = place(&pool, "", "'buy', 'market', 1").await;
    db::fill(&pool, &open, 100.0).await.unwrap().unwrap();
    let close = place(
        &pool,
        ", take_profit, stop_loss",
        "'sell', 'market', 1, 80, 120",
    )
    .await;
    db::fill(&pool, &close, 100.0).await.unwrap().unwrap();
    assert_eq!(position(&pool).await, None);
    assert_eq!(open_orders(&pool).await, 0);

    // A flip's bracket covers the new position only, and its stop comes first.
    let open = place(&pool, "", "'buy', 'market', 1").await;
    db::fill(&pool, &open, 100.0).await.unwrap().unwrap();
    let flip = place(
        &pool,
        ", take_profit, stop_loss",
        "'sell', 'market', 3, 80, 120",
    )
    .await;
    db::fill(&pool, &flip, 100.0).await.unwrap().unwrap();
    assert_eq!(position(&pool).await, Some(-2.0));
    let qty: Vec<f64> = sqlx::query_scalar("SELECT qty FROM paper_order WHERE status = 'open'")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(qty, [2.0, 2.0]);
    let (_, exits) = db::load_all(&pool).await.unwrap().remove(0);
    assert!(
        (exits[0].price - 120.0).abs() < 1e-9,
        "the stop is checked first"
    );

    // Flipping into more than the balance allows is refused, even when the size shrinks.
    sqlx::query("UPDATE paper_account SET balance = 150")
        .execute(&pool)
        .await
        .unwrap();
    let flip = place(&pool, "", "'buy', 'market', 3.9").await;
    let out = db::fill(&pool, &flip, 100.0).await.unwrap().unwrap();
    assert_eq!(out.event.kind, "rejected");
    assert_eq!(position(&pool).await, Some(-2.0));
    let close = place(&pool, "", "'buy', 'market', 2").await;
    db::fill(&pool, &close, 100.0).await.unwrap().unwrap();
    assert_eq!(position(&pool).await, None);
    let before = balance(&pool).await;

    // More than the account can hold is rejected and changes nothing.
    let huge = place(&pool, "", "'buy', 'market', 2000").await;
    let out = db::fill(&pool, &huge, 100.0).await.unwrap().unwrap();
    assert_eq!(out.event.kind, "rejected");
    assert_eq!(position(&pool).await, None);
    assert!((balance(&pool).await - before).abs() < 1e-6);
}
