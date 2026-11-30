-- Native 1-second bars, built from trade streams (not klines). Short retention: a full
-- day is 86 400 rows per symbol, and only trade-stream symbols write here.

CREATE TABLE IF NOT EXISTS market.bars_1s (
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
  tsdb.chunk_interval = '1 day',
  tsdb.enable_columnstore = true,
  tsdb.segmentby = 'symbol_id',
  tsdb.orderby = 'ts DESC'
);

DO $$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'market' AND table_name = 'bars_1s'
        AND column_name IN ('symbol_id', 'ts', 'open', 'high', 'low', 'close', 'volume')) <> 7 THEN
    RAISE EXCEPTION 'market.bars_1s has an unexpected shape; recreate the dev volume (pnpm infra:reset)';
  END IF;
END $$;

SELECT add_retention_policy('market.bars_1s', INTERVAL '3 days', if_not_exists => true);
