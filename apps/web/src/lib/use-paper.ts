'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { PaperEvent, type ModifyOrder, type PaperState, type PlaceOrder } from '@repo/types';
import { authClient } from './auth-client';
import { formatPrice, symbolOf } from './format';
import { markToMarket } from './paper-math';
import { paperApi } from './paper-api';
import { getRealtime } from './realtime-client';
import { useToasts } from './toasts';

export const PAPER_KEY = ['paper'] as const;

/** The signed-in user's paper account (disabled when signed out). */
export function usePaper() {
  const { data: session } = authClient.useSession();
  return useQuery({
    queryKey: [...PAPER_KEY, session?.user.id],
    queryFn: paperApi.state,
    enabled: !!session,
  });
}

const toastError = (title: string) => (e: Error) =>
  useToasts.getState().push({ title, body: e.message, tone: 'error' });

export function usePaperActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: PAPER_KEY });
  return {
    place: useMutation({
      mutationFn: (o: PlaceOrder) => paperApi.place(o),
      onSuccess: refresh,
      onError: toastError('Order not placed'),
    }),
    modify: useMutation({
      mutationFn: ({ id, ...m }: ModifyOrder & { id: string }) => paperApi.modify(id, m),
      onSettled: refresh, // on failure the line snaps back to the stored price
      onError: toastError('Order not modified'),
    }),
    cancel: useMutation({
      mutationFn: (id: string) => paperApi.cancel(id),
      onSettled: refresh,
      onError: toastError('Order not cancelled'),
    }),
    close: useMutation({
      mutationFn: (ticker: string) => paperApi.close(ticker),
      onSuccess: refresh,
      onError: toastError('Position not closed'),
    }),
    reset: useMutation({
      mutationFn: (balance: number) => paperApi.reset(balance),
      onSuccess: (state) => qc.setQueriesData({ queryKey: PAPER_KEY }, state),
      onError: toastError('Account not reset'),
    }),
  };
}

/** Fills and system cancels/rejections over SSE: toast + refreshed account. */
export function usePaperStream() {
  const { data: session } = authClient.useSession();
  const qc = useQueryClient();
  const userId = session?.user.id;
  useEffect(() => {
    if (!userId || typeof EventSource === 'undefined') return;
    const source = new EventSource(paperApi.streamUrl, { withCredentials: true });
    source.addEventListener('paper', (e) => {
      const parsed = PaperEvent.safeParse(JSON.parse((e as MessageEvent<string>).data));
      if (!parsed.success) return;
      const { type, order, fill, reason } = parsed.data;
      const what = `${order.side === 'buy' ? 'Buy' : 'Sell'} ${order.type} ${symbolOf(order.ticker)}`;
      if (type === 'fill' && fill) {
        useToasts.getState().push({
          title: `Filled: ${what}`,
          body: `${fill.qty} @ ${fill.price}${fill.realizedPnl ? ` · P&L ${fill.realizedPnl.toFixed(2)}` : ''}`,
          tone: 'info',
        });
      } else if (type === 'rejected') {
        useToasts
          .getState()
          .push({ title: `Rejected: ${what}`, body: reason ?? '', tone: 'error' });
      }
      void qc.invalidateQueries({ queryKey: PAPER_KEY });
    });
    // Anything missed while disconnected: just refetch.
    source.addEventListener('open', () => void qc.invalidateQueries({ queryKey: PAPER_KEY }));
    return () => source.close();
  }, [userId, qc]);
}

/** Live last prices (1m stream) for a set of tickers. */
export function useLivePrices(tickers: readonly string[]) {
  const key = [...new Set(tickers)].sort().join(',');
  const [prices, setPrices] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!key) return;
    const rt = getRealtime();
    const offs = key
      .split(',')
      .map((t) => rt.subscribe(t, '1m', ({ bar }) => setPrices((p) => ({ ...p, [t]: bar.close }))));
    return () => offs.forEach((off) => off());
  }, [key]);
  return prices;
}

export function useAccountView(state: PaperState | undefined, extraTickers: string[] = []) {
  const tickers = useMemo(
    () => [...(state?.positions.map((p) => p.ticker) ?? []), ...extraTickers],
    [state, extraTickers],
  );
  const prices = useLivePrices(tickers);
  return { view: state ? markToMarket(state, prices) : null, prices };
}

export const money = (v: number) => formatPrice(v, 2);
