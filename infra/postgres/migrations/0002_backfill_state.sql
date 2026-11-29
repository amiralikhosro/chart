-- How far REST backfill has confirmed contiguous history, per symbol and base table.
-- Kept separate from max(ts): the live stream writes the newest bar first, which would
-- otherwise make every gap invisible.
CREATE TABLE IF NOT EXISTS market.backfill_state (
  symbol_id   integer     NOT NULL,
  base_table  text        NOT NULL CHECK (base_table IN ('bars_1m', 'bars_1d')),
  through_ts  timestamptz NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol_id, base_table)
);
