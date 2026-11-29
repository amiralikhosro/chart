'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { Quote } from '@repo/types';
import { fetchQuotes } from '@/lib/api';
import { formatPct, formatPrice, symbolOf } from '@/lib/format';
import { getRealtime } from '@/lib/realtime-client';
import { useWorkspace } from '@/lib/store';

/** Snapshot from REST, then live from each symbol's 1D bar (open = day open). */
function useLiveQuotes(tickers: string[]) {
  const snapshot = useQuery({
    queryKey: ['quotes', tickers],
    queryFn: ({ signal }) => fetchQuotes(tickers, signal),
    enabled: tickers.length > 0,
  });
  const [live, setLive] = useState<Record<string, Quote>>({});

  useEffect(() => {
    const rt = getRealtime();
    const offs = tickers.map((t) =>
      rt.subscribe(t, '1D', ({ bar }) =>
        setLive((prev) => ({
          ...prev,
          [t]: {
            ticker: t,
            price: bar.close,
            dayOpen: bar.open,
            changePct: bar.open ? ((bar.close - bar.open) / bar.open) * 100 : 0,
            time: bar.time,
          },
        })),
      ),
    );
    return () => offs.forEach((off) => off());
  }, [tickers]);

  const byTicker = new Map(snapshot.data?.map((q) => [q.ticker, q]));
  return (t: string) => live[t] ?? byTicker.get(t);
}

export function Watchlist() {
  const { watchlist, ticker, setTicker, removeFromWatchlist, setSearchOpen } = useWorkspace();
  const quote = useLiveQuotes(watchlist);

  return (
    <aside
      className="flex min-h-0 flex-col border-l border-border bg-surface"
      aria-label="Watchlist"
    >
      <div className="flex items-center justify-between px-3 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Watchlist</h2>
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="rounded px-1.5 text-fg-muted hover:bg-surface-raised hover:text-fg"
          aria-label="Add symbol"
        >
          +
        </button>
      </div>
      <div className="grid grid-cols-[1fr_auto_auto] px-3 pb-1 text-[11px] text-fg-muted">
        <span>Symbol</span>
        <span className="w-24 text-right">Last</span>
        <span className="w-16 text-right">Chg%</span>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {watchlist.map((t) => {
          const q = quote(t);
          const tone = !q ? 'text-fg-muted' : q.changePct >= 0 ? 'text-up' : 'text-down';
          return (
            <li key={t} className="group relative">
              <button
                type="button"
                onClick={() => setTicker(t)}
                aria-current={t === ticker}
                className={`grid w-full grid-cols-[1fr_auto_auto] items-center px-3 py-1.5 text-left text-sm hover:bg-surface-raised ${
                  t === ticker ? 'bg-surface-raised' : ''
                }`}
              >
                <span className="truncate font-medium">{symbolOf(t)}</span>
                <span className="w-24 text-right font-mono tabular-nums" data-testid={`last-${t}`}>
                  {q ? formatPrice(q.price, q.price < 1 ? 4 : 2) : '—'}
                </span>
                <span className={`w-16 text-right font-mono tabular-nums ${tone}`}>
                  {q ? formatPct(q.changePct) : '—'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => removeFromWatchlist(t)}
                aria-label={`Remove ${symbolOf(t)}`}
                className="absolute right-1 top-1/2 hidden -translate-y-1/2 rounded bg-surface-raised px-1.5 text-fg-muted hover:text-down group-hover:block"
              >
                ×
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
