-- symbol_stats is rewritten every few seconds per symbol. The quote-volume index (unused:
-- the screener sorts its few hundred rows in memory) made every update a non-HOT one,
-- bloating the table. Without it, and with free space on each page, updates stay in place.
DROP INDEX IF EXISTS market.symbol_stats_quote_volume_idx;
ALTER TABLE market.symbol_stats SET (
  fillfactor = 50,
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 1000
);
