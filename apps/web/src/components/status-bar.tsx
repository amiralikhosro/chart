'use client';

import { useEffect, useState } from 'react';
import type { RealtimeStatus } from '@/lib/realtime';
import { getRealtime } from '@/lib/realtime-client';
import { exchangeOf } from '@/lib/format';
import { useWorkspace } from '@/lib/store';
import { ApiStatus } from './api-status';
import { TIME_ZONES, resolveZone, utcOffsetLabel } from '@/lib/time-zone';

const LABEL: Record<RealtimeStatus, string> = {
  open: 'Live',
  connecting: 'Connecting…',
  closed: 'Offline — reconnecting',
};

const EXCHANGE_NAME: Record<string, string> = {
  BINANCE: 'Binance',
  LBANK: 'LBank',
  BYBIT: 'Bybit',
  OKX: 'OKX',
};

export function StatusBar() {
  const exchange = exchangeOf(useWorkspace((s) => s.ticker));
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
      <span className="ml-auto hidden md:inline">
        Data: {EXCHANGE_NAME[exchange] ?? exchange} public market data
      </span>
      <Clock />
    </footer>
  );
}

/** Live clock in the chart's time zone, which it also sets (axis labels follow). */
function Clock() {
  const zone = useWorkspace((s) => s.timeZone);
  const setZone = useWorkspace((s) => s.setTimeZone);
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const time = now
    ? new Intl.DateTimeFormat(undefined, {
        timeZone: resolveZone(zone),
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }).format(now)
    : '--:--:--';
  return (
    <label className="ml-auto flex items-center gap-1.5 md:ml-0" title="Chart time zone">
      <span className="font-mono tabular-nums text-fg" data-testid="clock">
        {time}
      </span>
      <select
        aria-label="Time zone"
        value={zone}
        onChange={(e) => setZone(e.target.value)}
        className="h-6 rounded bg-transparent text-xs text-fg-muted hover:text-fg"
      >
        {TIME_ZONES.map((z) => (
          <option key={z.id} value={z.id}>
            {now ? `${z.label} (${utcOffsetLabel(z.id, now)})` : z.label}
          </option>
        ))}
      </select>
    </label>
  );
}
