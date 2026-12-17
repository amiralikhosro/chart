import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Quote } from '@repo/types';
import { fetchQuotes } from './api';
import { getRealtime } from './realtime-client';

/** Quote text doesn't need every trade: ~4 updates/s per list keeps it live and cheap. */
const QUOTE_FLUSH_MS = 250;

/** Snapshot from REST, then live from each symbol's 1D bar (open = day open). */
export function useLiveQuotes(tickers: string[]) {
  const snapshot = useQuery({
    queryKey: ['quotes', tickers],
    queryFn: ({ signal }) => fetchQuotes(tickers, signal),
    enabled: tickers.length > 0,
  });
  const [live, setLive] = useState<Record<string, Quote>>({});

  useEffect(() => {
    const rt = getRealtime();
    // Trade streams push up to ~10×/s per ticker: collect them and re-render at most every
    // QUOTE_FLUSH_MS, only when a price actually moved.
    let pending: Record<string, Quote> = {};
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      const batch = pending;
      pending = {};
      setLive((prev) => {
        let next: Record<string, Quote> | null = null;
        for (const [t, q] of Object.entries(batch)) {
          const old = prev[t];
          if (old && old.price === q.price && old.dayOpen === q.dayOpen && old.time === q.time)
            continue;
          (next ??= { ...prev })[t] = q;
        }
        return next ?? prev;
      });
    };
    const offs = tickers.map((t) =>
      rt.subscribe(t, '1D', ({ bar }) => {
        pending[t] = {
          ticker: t,
          price: bar.close,
          dayOpen: bar.open,
          changePct: bar.open ? ((bar.close - bar.open) / bar.open) * 100 : 0,
          time: bar.time,
        };
        timer ??= setTimeout(flush, QUOTE_FLUSH_MS);
      }),
    );
    return () => {
      offs.forEach((off) => off());
      if (timer) clearTimeout(timer);
    };
  }, [tickers]);

  const byTicker = useMemo(
    () => new Map(snapshot.data?.map((q) => [q.ticker, q])),
    [snapshot.data],
  );
  return useCallback(
    (t: string): Quote | undefined => {
      const snap = byTicker.get(t);
      // The stream doesn't carry the precision.
      return live[t] ? { ...live[t], pricePrecision: snap?.pricePrecision } : snap;
    },
    [live, byTicker],
  );
}
