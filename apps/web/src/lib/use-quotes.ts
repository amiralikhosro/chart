import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { Quote } from '@repo/types';
import { fetchQuotes } from './api';
import { getRealtime } from './realtime-client';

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
