-- Perpetual swaps: stored as symbols with asset_class = 'futures' and a `.P` ticker suffix
-- (`BINANCE:BTCUSDT.P`), next to the spot pair of the same exchange.

-- Funding of perpetuals, polled with the 24h stats (NULL for spot and for venues that
-- publish funding per instrument only).
ALTER TABLE market.symbol_stats ADD COLUMN IF NOT EXISTS funding_rate double precision;
ALTER TABLE market.symbol_stats ADD COLUMN IF NOT EXISTS next_funding_at timestamptz;

-- The screener and search filter by market (spot vs perpetual) within an exchange.
CREATE INDEX IF NOT EXISTS symbols_exchange_class_idx
  ON market.symbols (exchange, asset_class) WHERE tier IS NOT NULL;
