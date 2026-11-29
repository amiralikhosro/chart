-- Runs once on first container start.
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- Market data lives in its own schema; app tables (users, layouts…) live in public.
CREATE SCHEMA IF NOT EXISTS market;

-- 1-minute OHLCV bars. Higher timeframes come from continuous aggregates (Phase 1).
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
