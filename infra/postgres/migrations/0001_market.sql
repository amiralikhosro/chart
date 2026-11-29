-- Market data schema. Idempotent: dev volumes created before migrations existed
-- already have market.bars_1m from the old init.sql (same shape, asserted below).

CREATE SCHEMA IF NOT EXISTS market;

CREATE TABLE IF NOT EXISTS market.symbols (
  id              serial PRIMARY KEY,
  ticker          text        NOT NULL UNIQUE,   -- "BINANCE:BTCUSDT"
  exchange        text        NOT NULL,
  base            text        NOT NULL,
  quote           text        NOT NULL,
  name            text        NOT NULL,
  asset_class     text        NOT NULL DEFAULT 'crypto',
  timezone        text        NOT NULL DEFAULT 'UTC',
  price_precision smallint    NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- 1-minute bars: source for every intraday interval (time_bucket at query time).
CREATE TABLE IF NOT EXISTS market.bars_1m (
  symbol_id  integer          NOT NULL,
  ts         timestamptz      NOT NULL,
  open       double precision NOT NULL,
  high       double precision NOT NULL,
  low        double precision NOT NULL,
  close      double precision NOT NULL,
  volume     double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (symbol_id, ts)
) WITH (
  tsdb.hypertable,
  tsdb.partition_column = 'ts',
  tsdb.chunk_interval = '7 days',
  tsdb.enable_columnstore = true,
  tsdb.segmentby = 'symbol_id',
  tsdb.orderby = 'ts DESC'
);

-- Native daily bars (years of history in a few requests): source for 1D/1W/1M.
CREATE TABLE IF NOT EXISTS market.bars_1d (
  symbol_id  integer          NOT NULL,
  ts         timestamptz      NOT NULL,
  open       double precision NOT NULL,
  high       double precision NOT NULL,
  low        double precision NOT NULL,
  close      double precision NOT NULL,
  volume     double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (symbol_id, ts)
) WITH (
  tsdb.hypertable,
  tsdb.partition_column = 'ts',
  tsdb.chunk_interval = '365 days',
  tsdb.enable_columnstore = true,
  tsdb.segmentby = 'symbol_id',
  tsdb.orderby = 'ts DESC'
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bars_1m', 'bars_1d'] LOOP
    IF (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = 'market' AND table_name = t
          AND column_name IN ('symbol_id', 'ts', 'open', 'high', 'low', 'close', 'volume')) <> 7 THEN
      RAISE EXCEPTION 'market.% has an unexpected shape; recreate the dev volume (pnpm infra:reset)', t;
    END IF;
  END LOOP;
END $$;
