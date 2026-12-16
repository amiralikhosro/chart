'use client';

import { memo, useEffect, useMemo, useState } from 'react';
import type { RealtimeStatus } from '@/lib/realtime';
import { getRealtime } from '@/lib/realtime-client';
import { exchangeOf } from '@/lib/format';
import { delayedSeconds, spotSeconds } from '@/lib/intervals';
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
  DUKASCOPY: 'Dukascopy',
};

export function StatusBar() {
  const ticker = useWorkspace((s) => s.ticker);
  const exchange = exchangeOf(ticker);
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
        {spotSeconds(ticker) &&
          (delayedSeconds(ticker) ? ' (hourly, delayed)' : ', live quotes from Swissquote')}
      </span>
      <Clock />
    </footer>
  );
}

/** Live clock in the chart's time zone, which it also sets (axis labels follow). */
function Clock() {
  const zone = useWorkspace((s) => s.timeZone);
  const setZone = useWorkspace((s) => s.setTimeZone);
  return (
    <label className="ml-auto flex items-center gap-1.5 md:ml-0" title="Chart time zone">
      <ClockTime zone={zone} />
      <ZoneSelect zone={zone} onChange={setZone} />
    </label>
  );
}

/** The ticking time alone: one small text node re-renders each second, not the zone list. */
function ClockTime({ zone }: { zone: string }) {
  const format = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        timeZone: resolveZone(zone),
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }),
    [zone],
  );
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="font-mono tabular-nums text-fg" data-testid="clock">
      {now ? format.format(now) : '--:--:--'}
    </span>
  );
}

/** Zone picker; UTC offsets only change at DST switches, so labels are rebuilt hourly. */
const ZoneSelect = memo(function ZoneSelect(props: {
  zone: string;
  onChange: (zone: string) => void;
}) {
  const [hour, setHour] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setHour(Math.floor(Date.now() / 3_600_000));
    tick();
    const t = setInterval(tick, 60_000);
    return () => clearInterval(t);
  }, []);
  const options = useMemo(() => {
    const at = hour === null ? null : new Date(hour * 3_600_000);
    return TIME_ZONES.map((z) => (
      <option key={z.id} value={z.id}>
        {at ? `${z.label} (${utcOffsetLabel(z.id, at)})` : z.label}
      </option>
    ));
  }, [hour]);
  return (
    <select
      aria-label="Time zone"
      value={props.zone}
      onChange={(e) => props.onChange(e.target.value)}
      className="h-8 rounded-md bg-transparent px-1 text-sm text-fg-muted hover:text-fg"
    >
      {options}
    </select>
  );
});
