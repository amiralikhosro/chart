-- Listed markets (stocks, ETFs, forex, indices, futures): ingest stored Yahoo's running bar at
-- its last-trade time, so every poll added another "daily" bar to the same day and minutes at
-- 21:48:45. Daily bars were also keyed by session start, which put days into the wrong week or
-- month (forex in summer starts 23:00 UTC the day before). From here on minutes start on the
-- minute and days at UTC midnight of the exchange's calendar day (providers.rs yahoo_chart).

-- Most of these daily bars are compressed; the per-statement decompression cap is for OLTP.
SET LOCAL timescaledb.max_tuples_decompressed_per_dml_transaction = 0;

CREATE TEMP TABLE listed ON COMMIT DROP AS
SELECT id, CASE
    WHEN ticker = 'INDEX:NI225' THEN 'Asia/Tokyo'
    WHEN ticker = 'INDEX:HSI' THEN 'Asia/Hong_Kong'
    WHEN ticker = 'INDEX:UKX' THEN 'Europe/London'
    WHEN ticker = 'INDEX:DAX' THEN 'Europe/Berlin'
    WHEN exchange = 'FOREX' THEN 'Europe/London'
    ELSE timezone
  END AS zone
FROM market.symbols
WHERE exchange IN ('NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'BATS', 'INDEX', 'FOREX', 'HKEX', 'TSE',
                   'XETRA', 'SIX', 'COMEX', 'NYMEX');

-- One bar per exchange day: the most complete one (volume only grows during a session; without
-- volume the session-start row is the one that kept being refreshed).
CREATE TEMP TABLE listed_days ON COMMIT DROP AS
SELECT DISTINCT ON (d.symbol_id, day)
  d.symbol_id, (d.ts AT TIME ZONE l.zone)::date::timestamp AT TIME ZONE 'UTC' AS day,
  d.open, d.high, d.low, d.close, d.volume
FROM market.bars_1d d JOIN listed l ON l.id = d.symbol_id
WHERE d.open <> 0 AND d.high <> 0 AND d.low <> 0 AND d.close <> 0
ORDER BY d.symbol_id, day, d.volume DESC, d.ts;

-- `= ANY (ARRAY(...))`, not a subquery join: it is an index condition on every chunk, while a
-- join would decompress and scan all of them.
DELETE FROM market.bars_1d WHERE symbol_id = ANY (ARRAY(SELECT id FROM listed));
INSERT INTO market.bars_1d (symbol_id, ts, open, high, low, close, volume)
SELECT symbol_id, day, open, high, low, close, volume FROM listed_days;

-- Minutes off the grid exist only since the symbols were first polled. As literals the bounds
-- exclude the older, compressed chunks, which would otherwise all be decompressed.
DO $$
DECLARE
  since timestamptz := (SELECT min(s.created_at) FROM market.symbols s JOIN listed l ON l.id = s.id);
BEGIN
  IF since IS NOT NULL THEN
    EXECUTE format(
      'DELETE FROM market.bars_1m WHERE symbol_id = ANY (%L::int[]) AND ts >= %L::timestamptz
         AND ts <> date_trunc(''minute'', ts)',
      ARRAY(SELECT id FROM listed), since - INTERVAL '1 day');
  END IF;
END $$;

-- Fetch the last days again: they hold what polling missed.
UPDATE market.backfill_state
SET through_ts = date_trunc('day', now(), 'UTC') - INTERVAL '6 days'
WHERE symbol_id IN (SELECT id FROM listed)
  AND through_ts > date_trunc('day', now(), 'UTC') - INTERVAL '6 days';
