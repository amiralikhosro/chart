'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { fetchQuotes, searchSymbols } from '@/lib/api';
import { baseOfTicker } from '@/lib/coin-icon';
import { exchangeOf, formatPct, formatPrice, symbolOf } from '@/lib/format';
import { useWorkspace } from '@/lib/store';
import { UiIcon } from './ui-icons';

/**
 * The active symbol's provider, as a menu of every exchange that lists the same pair:
 * live price and day change side by side, one click to move the chart there.
 */
export function ProviderSwitcher() {
  const ticker = useWorkspace((s) => s.ticker);
  const setTicker = useWorkspace((s) => s.setTicker);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  const others = tickers.length - 1;
  const perp = symbol.endsWith('.P');
  return (
    <div ref={root} className="relative mr-2">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Provider ${exchangeOf(ticker)}${perp ? ' perpetual' : ''}${others > 0 ? `, ${others} more` : ''}`}
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium text-fg-muted hover:bg-surface-raised hover:text-fg"
      >
        {exchangeOf(ticker)}
        {perp && <span className="text-accent">PERP</span>}
        {/* Fixed slot: the count arrives after load and must not shift the header. */}
        <span
          className={`w-6 rounded text-center font-mono text-2xs ${others > 0 ? 'bg-surface-raised' : ''}`}
        >
          {others > 0 ? `+${others}` : ''}
        </span>
        <UiIcon name="chevron-down" size={12} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label={`${pair} providers`}
          className="absolute left-0 top-8 z-40 w-72 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto max-md:max-h-[75dvh] max-md:overflow-y-auto overflow-hidden rounded-lg border border-border bg-surface py-1 shadow-menu"
        >
          <p className="px-3 py-1 text-2xs font-medium text-fg-muted">{pair} on</p>
          {listings.isPending && <p className="px-3 py-2 text-sm text-fg-muted">Loading…</p>}
          {listings.data?.map((s) => {
            const q = quotes.data?.find((x) => x.ticker === s.ticker);
            const current = s.ticker === ticker;
            const tone = !q ? '' : q.changePct > 0 ? 'text-up' : q.changePct < 0 ? 'text-down' : '';
            return (
              <button
                key={s.ticker}
                type="button"
                role="menuitemradio"
                aria-checked={current}
                onClick={() => {
                  if (!current) setTicker(s.ticker);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-raised ${
                  current ? 'text-accent' : ''
                }`}
              >
                <span className="w-4 text-center" aria-hidden>
                  {current && <UiIcon name="check" />}
                </span>
                <span className="flex-1 font-medium">
                  {s.exchange}
                  {s.assetClass === 'futures' && (
                    <span className="ml-1.5 text-2xs font-medium text-accent">PERP</span>
                  )}
                </span>
                <span className="font-mono tabular-nums text-fg">
                  {q ? formatPrice(q.price, s.pricePrecision) : '—'}
                </span>
                <span className={`w-16 text-right font-mono text-xs tabular-nums ${tone}`}>
                  {q ? formatPct(q.changePct) : ''}
                </span>
              </button>
            );
          })}
          {listings.data?.length === 1 && (
            <p className="px-3 py-1.5 text-xs text-fg-muted">Only listed on this provider.</p>
          )}
        </div>
      )}
    </div>
  );
}
