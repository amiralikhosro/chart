-- Market universe: which symbols ingest currently tracks, and 24h stats for screening.

-- 'top' | 'standard' while tracked; NULL once a symbol drops out of the universe
-- (its history stays queryable, it just stops updating and leaves the screener).
ALTER TABLE market.symbols ADD COLUMN IF NOT EXISTS tier text
  CHECK (tier IN ('top', 'standard'));
ALTER TABLE market.symbols ADD COLUMN IF NOT EXISTS volume_rank integer;

-- Rolling 24h statistics, one row per symbol, overwritten every few seconds by ingest.
-- Small (one row per symbol) and update-heavy: a plain table, not a hypertable.
CREATE TABLE IF NOT EXISTS market.symbol_stats (
  symbol_id         integer PRIMARY KEY REFERENCES market.symbols (id) ON DELETE CASCADE,
  price             double precision NOT NULL,
  open_24h          double precision NOT NULL,
  high_24h          double precision NOT NULL,
  low_24h           double precision NOT NULL,
  volume_24h        double precision NOT NULL,   -- base asset
  quote_volume_24h  double precision NOT NULL,   -- quote asset (USDT): the ranking measure
  change_pct_24h    double precision NOT NULL,
  updated_at        timestamptz      NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS symbol_stats_quote_volume_idx ON market.symbol_stats (quote_volume_24h DESC);
CREATE INDEX IF NOT EXISTS symbols_tier_idx ON market.symbols (tier) WHERE tier IS NOT NULL;
