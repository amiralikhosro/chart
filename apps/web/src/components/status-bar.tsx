'use client';

import { useEffect, useState } from 'react';
import type { RealtimeStatus } from '@/lib/realtime';
import { getRealtime } from '@/lib/realtime-client';
import { ApiStatus } from './api-status';

const LABEL: Record<RealtimeStatus, string> = {
  open: 'Live',
  connecting: 'Connecting…',
  closed: 'Offline — reconnecting',
};

export function StatusBar() {
  const [status, setStatus] = useState<RealtimeStatus>('connecting');
  useEffect(() => getRealtime().onStatus(setStatus), []);
  const dot = status === 'open' ? 'bg-up' : status === 'connecting' ? 'bg-fg-muted' : 'bg-down';
  return (
    <footer className="flex items-center gap-4 border-t border-border bg-surface px-3 py-1 text-xs text-fg-muted">
      <span className="flex items-center gap-1.5" data-testid="realtime-status">
        <span className={`size-2 rounded-full ${dot}`} aria-hidden />
        {LABEL[status]}
      </span>
      <ApiStatus />
      <span className="ml-auto">Data: Binance public market data · times in your local zone</span>
    </footer>
  );
}
