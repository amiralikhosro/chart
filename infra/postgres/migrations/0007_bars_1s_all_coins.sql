-- Every crypto symbol now writes 1s bars (~650 rows/s, ~8 GB a day uncompressed), so chunks
-- are short and compressed within hours instead of after a day.

SELECT set_chunk_time_interval('market.bars_1s', INTERVAL '2 hours');

SELECT remove_compression_policy('market.bars_1s', if_exists => true);
SELECT add_compression_policy('market.bars_1s', INTERVAL '2 hours',
                              schedule_interval => INTERVAL '30 minutes');

-- Retention ran once a day, which kept up to a day of extra chunks.
SELECT remove_retention_policy('market.bars_1s', if_exists => true);
SELECT add_retention_policy('market.bars_1s', INTERVAL '3 days',
                            schedule_interval => INTERVAL '2 hours');
