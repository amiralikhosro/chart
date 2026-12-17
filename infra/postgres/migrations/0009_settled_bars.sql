-- Finished bars used to lose to a live snapshot with a larger volume (a trade counted on
-- top of a kline that already included it), so some minutes kept a wrong close and volume.
-- Ingest now lets finished bars win; this makes it fetch the affected history once more.

-- Binance perpetuals: every finished day is replaced once by the official archive file.
CREATE TABLE IF NOT EXISTS market.archive_days (
  symbol_id  integer NOT NULL REFERENCES market.symbols (id) ON DELETE CASCADE,
  day        date    NOT NULL,
  PRIMARY KEY (symbol_id, day)
);

-- Only what is not compressed yet (7 days): rewriting older chunks would unpack them whole.
-- Older complete days count as done.
INSERT INTO market.archive_days (symbol_id, day)
SELECT b.symbol_id, (b.ts AT TIME ZONE 'UTC')::date
FROM market.bars_1m b
JOIN market.symbols s ON s.id = b.symbol_id
WHERE s.exchange = 'BINANCE' AND s.asset_class = 'futures'
  AND b.ts > now() - INTERVAL '31 days'
  AND b.ts < date_trunc('day', now(), 'UTC') - INTERVAL '6 days'
GROUP BY 1, 2
HAVING count(*) >= 1440;

-- Venues whose trades moved the stored minute: re-fetch what the live stream wrote.
UPDATE market.backfill_state b
SET through_ts = least(b.through_ts, now() - INTERVAL '6 days')
FROM market.symbols s
WHERE s.id = b.symbol_id AND b.base_table = 'bars_1m' AND s.tier IS NOT NULL
  AND (s.exchange IN ('BINANCE', 'BYBIT') OR (s.exchange = 'LBANK' AND s.asset_class = 'futures'));

-- Kraken's legacy asset codes leaked into tickers: KRAKEN:XETHUSD is KRAKEN:ETHUSD.
UPDATE market.symbols s
SET ticker = 'KRAKEN:' || m.base || 'USD', base = m.base,
    name = replace(s.name, m.code, m.base)
FROM (VALUES ('XETC', 'ETC'), ('XETH', 'ETH'), ('XLTC', 'LTC'), ('XXLM', 'XLM'),
             ('XXMR', 'XMR'), ('XXRP', 'XRP'), ('XZEC', 'ZEC'), ('XMLN', 'MLN'),
             ('XREP', 'REP'), ('ZAUD', 'AUD'), ('ZEUR', 'EUR'), ('ZGBP', 'GBP'),
             ('ZCAD', 'CAD'), ('ZJPY', 'JPY')) AS m (code, base)
WHERE s.exchange = 'KRAKEN' AND s.base = m.code
  AND NOT EXISTS (SELECT 1 FROM market.symbols o WHERE o.ticker = 'KRAKEN:' || m.base || 'USD');
