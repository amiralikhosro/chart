'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { fetchQuotes, searchSymbols } from '@/lib/api';
import { baseOfTicker } from '@/lib/coin-icon';
import { exchangeOf, formatPct, formatPrice, symbolOf } from '@/lib/format';
import { useWorkspace } from '@/lib/store';
import { SearchSelect } from './search-select';

/**
 * The active symbol's provider, as a searchable select of every exchange that lists the same pair:
 * live price and day change side by side, one click to move the chart there.
 */
export function ProviderSwitcher() {
  const ticker = useWorkspace((s) => s.ticker);
  const setTicker = useWorkspace((s) => s.setTicker);
  const [open, setOpen] = useState(false);
  const symbol = symbolOf(ticker);
  // Spot and perpetual of the same pair belong together (`BTCUSDT`, `BTCUSDT.P`).
  // USD and USDT crypto quotes of one base are the same market on different venues.
  const pair = symbol.replace(/\.P$/, '');
  const crypto = ['BINANCE', 'LBANK', 'BYBIT', 'OKX', 'COINBASE', 'KRAKEN'].includes(
    exchangeOf(ticker),
  );
  const query = crypto ? baseOfTicker(ticker) : pair;

  const listings = useQuery({
    queryKey: ['listings', query],
    queryFn: ({ signal }) => searchSymbols(query, signal, undefined, 50),
    select: (rows) =>
      rows
        .filter((s) => {
          if (crypto) {
            return (
              (s.assetClass === 'crypto' || s.assetClass === 'futures') &&
              baseOfTicker(s.ticker) === query
            );
          }
          return symbolOf(s.ticker).replace(/\.P$/, '') === pair;
        })
        // Spot first, then perpetuals; exchanges in search order within each.
        .sort((a, b) => Number(a.assetClass === 'futures') - Number(b.assetClass === 'futures')),
    staleTime: 300_000,
  });
  const tickers = listings.data?.map((s) => s.ticker) ?? [];
  const quotes = useQuery({
    queryKey: ['quotes', tickers],
    queryFn: ({ signal }) => fetchQuotes(tickers, signal),
    enabled: open && tickers.length > 0,
    refetchInterval: open ? 5_000 : false,
  });

  const perp = symbol.endsWith('.P');
  const options = (listings.data ?? []).map((s) => {
    const q = quotes.data?.find((x) => x.ticker === s.ticker);
    const tone = !q ? '' : q.changePct > 0 ? 'text-up' : q.changePct < 0 ? 'text-down' : '';
    return {
      value: s.ticker,
      label: s.exchange,
      detail: symbolOf(s.ticker).replace(/\.P$/, ''),
      group: crypto ? (s.assetClass === 'futures' ? 'Perpetual' : 'Spot') : undefined,
      trailing: (
        <>
          <span className="font-mono text-sm tabular-nums">
            {q ? formatPrice(q.price, s.pricePrecision) : '—'}
          </span>
          <span className={`w-14 text-right font-mono text-xs tabular-nums ${tone}`}>
            {q ? formatPct(q.changePct) : ''}
          </span>
        </>
      ),
    };
  });
  return (
    <SearchSelect
      label={`Provider: ${exchangeOf(ticker)}${perp ? ' perpetual' : ''}`}
      value={ticker}
      options={options}
      onChange={setTicker}
      placeholder="Search providers"
      loading={listings.isPending}
      width={352}
      className="mr-2"
      onOpenChange={setOpen}
    >
      {exchangeOf(ticker)}
      {perp && <span className="text-xs text-fg-muted">Perp</span>}
    </SearchSelect>
  );
}
