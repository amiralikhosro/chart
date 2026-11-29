'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AlertEvent, describeCondition } from '@repo/types';
import { alertsApi } from './alerts-api';
import { authClient } from './auth-client';
import { symbolOf } from './format';
import { useToasts } from './toasts';

/** The signed-in user's alerts (empty when signed out). */
export function useAlertList() {
  const { data: session } = authClient.useSession();
  return useQuery({
    queryKey: ['alerts', session?.user.id],
    queryFn: alertsApi.list,
    enabled: !!session,
  });
}

/** Live alert events over SSE: toast + desktop notification + refreshed list. */
export function useAlertStream() {
  const { data: session } = authClient.useSession();
  const qc = useQueryClient();
  const userId = session?.user.id;

  useEffect(() => {
    if (!userId || typeof EventSource === 'undefined') return;
    const source = new EventSource(alertsApi.streamUrl, { withCredentials: true });
    let lastSeen = new Date().toISOString();
    let opened = false;
    const show = (ev: AlertEvent) => {
      if (ev.firedAt > lastSeen) lastSeen = ev.firedAt;
      const title = ev.condition
        ? `${symbolOf(ev.ticker)} ${describeCondition(ev.condition)} ${ev.level}`
        : `${symbolOf(ev.ticker)} alert`;
      const body = ev.message || `Price ${ev.price}`;
      useToasts.getState().push({ title, body, tone: 'alert' });
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification(title, { body, tag: ev.id });
      }
      void qc.invalidateQueries({ queryKey: ['alerts'] });
      void qc.invalidateQueries({ queryKey: ['alert-events'] });
    };
    source.addEventListener('alert', (e) => {
      const parsed = AlertEvent.safeParse(JSON.parse((e as MessageEvent<string>).data));
      if (parsed.success) show(parsed.data);
    });
    // The stream drops events while reconnecting: fetch what fired in the gap.
    source.addEventListener('open', () => {
      if (opened) {
        void alertsApi
          .events(lastSeen)
          .then((events) => events.reverse().slice(-3).forEach(show))
          .catch(() => {});
      }
      opened = true;
    });
    return () => source.close();
  }, [userId, qc]);
}
