'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ScreenerRow } from '@repo/types';
import { formatPct, formatPrice, formatVolume } from '@/lib/format';
import { fetchExchanges, fetchScreener, symbolPath } from '@/lib/markets-api';
import { squarify, type Tile } from '@/lib/treemap';

type Metric = 'changePct' | 'changeWeekPct' | 'changeMonthPct';

const METRICS: { key: Metric; label: string; scale: number }[] = [
  // Saturation is reached at ±scale percent: a fixed scale keeps colors comparable over time.
  { key: 'changePct', label: '24h', scale: 8 },
  { key: 'changeWeekPct', label: '1W', scale: 20 },
  { key: 'changeMonthPct', label: '1M', scale: 40 },
];
const COUNTS = [50, 100, 200, 300] as const;

type HeatMarket = 'spot' | 'perp' | 'stock' | 'commodity';

const CRYPTO_EXCHANGES = new Set(['LBANK', 'BINANCE', 'BYBIT', 'OKX', 'COINBASE', 'KRAKEN']);
const STOCK_EXCHANGES = new Set([
  'NASDAQ',
  'NYSE',
  'AMEX',
  'ARCA',
  'BATS',
  'HKEX',
  'SIX',
  'TSE',
  'XETRA',
]);
const COMMODITY_EXCHANGES = new Set(['COMEX', 'NYMEX', 'DUKASCOPY']);

function exchangesFor(market: HeatMarket): Set<string> {
  if (market === 'stock') return STOCK_EXCHANGES;
  if (market === 'commodity') return COMMODITY_EXCHANGES;
  return CRYPTO_EXCHANGES;
}

function defaultExchange(market: HeatMarket): string {
  if (market === 'stock') return 'NASDAQ';
  if (market === 'commodity') return 'COMEX';
  return 'BINANCE';
}

const MARKET_COPY: Record<HeatMarket, { title: string; volume: string }> = {
  spot: { title: 'Crypto heatmap', volume: '24h volume (USDT)' },
  perp: { title: 'Perpetual heatmap', volume: '24h volume (USDT)' },
  stock: { title: 'Stocks heatmap', volume: '24h volume' },
  commodity: { title: 'Commodities heatmap', volume: '24h volume' },
};

/**
 * Diverging fill: neutral gray at 0, toward up/down hues with |change|. A sqrt ramp makes
 * small moves visible without saturating everything.
 */
export function heatColor(change: number | null, scale: number): string {
  if (change == null || !Number.isFinite(change)) return 'var(--heat-none)';
  const t = Math.min(1, Math.sqrt(Math.abs(change) / scale));
  const pole = change >= 0 ? 'var(--heat-up)' : 'var(--heat-down)';
  return `color-mix(in oklch, ${pole} ${(t * 100).toFixed(1)}%, var(--heat-neutral))`;
}

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const r = e!.contentRect;
      setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

export function Heatmap() {
  const [count, setCount] = useState<(typeof COUNTS)[number]>(100);
  const [metric, setMetric] = useState<Metric>('changePct');
  // One exchange at a time: the same coin on several venues would appear several times.
  const [exchange, setExchange] = useState('BINANCE');
  // One market at a time: spot and perpetuals of the same coin would appear twice.
  const [market, setMarket] = useState<HeatMarket>('spot');
  const exchanges = useQuery({
    queryKey: ['exchanges'],
    queryFn: ({ signal }) => fetchExchanges(signal),
    staleTime: 300_000,
  });
  const venueIds = exchangesFor(market);
  const venues = (exchanges.data ?? [{ id: defaultExchange(market), symbols: 0 }]).filter((x) =>
    venueIds.has(x.id),
  );
  const copy = MARKET_COPY[market];

  useEffect(() => {
    if (!venueIds.has(exchange)) setExchange(defaultExchange(market));
  }, [market, exchange, venueIds]);
  const [hover, setHover] = useState<{ row: ScreenerRow; x: number; y: number } | null>(null);
  const [ref, size] = useSize<HTMLDivElement>();
  const { scale, label } = METRICS.find((m) => m.key === metric)!;

  const { data, isError } = useQuery({
    queryKey: ['heatmap', count, exchange, market],
    queryFn: ({ signal }) =>
      fetchScreener({ sort: 'volume', dir: 'desc', limit: count, exchange, market }, signal),
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  });

  const tiles: Tile<ScreenerRow>[] = useMemo(
    () => squarify(data?.rows ?? [], (r) => r.quoteVolume, { x: 0, y: 0, w: size.w, h: size.h }),
    [data, size.w, size.h],
  );

  const pill = (active: boolean) =>
    `h-8 rounded-md border px-2.5 text-sm ${
      active
        ? 'border-accent bg-accent/15 text-fg'
        : 'border-border text-fg-muted hover:bg-surface-raised hover:text-fg'
    }`;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div>
          <h1 className="text-xl font-semibold">{copy.title}</h1>
          <p className="text-sm text-fg-muted">
            Tile size: {copy.volume} · color: {label} change
          </p>
        </div>
        <div role="group" aria-label="Color by" className="flex gap-1">
          {METRICS.map((m) => (
            <button
              key={m.key}
              type="button"
              aria-pressed={metric === m.key}
              onClick={() => setMetric(m.key)}
              className={pill(metric === m.key)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Pairs shown" className="flex gap-1">
          {COUNTS.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={count === c}
              onClick={() => setCount(c)}
              className={pill(count === c)}
            >
              Top {c}
            </button>
          ))}
        </div>
        <select
          aria-label="Exchange"
          value={exchange}
          onChange={(e) => setExchange(e.target.value)}
          className="h-8 rounded-md border border-border bg-bg px-1 text-sm"
        >
          {(venues.length ? venues : [{ id: defaultExchange(market), symbols: 0 }]).map((x) => (
            <option key={x.id} value={x.id}>
              {x.id}
            </option>
          ))}
        </select>
        <select
          aria-label="Market"
          value={market}
          onChange={(e) => {
            const next = e.target.value as HeatMarket;
            setMarket(next);
            if (!exchangesFor(next).has(exchange)) setExchange(defaultExchange(next));
          }}
          className="h-8 rounded-md border border-border bg-bg px-1 text-sm"
        >
          <option value="spot">Spot</option>
          <option value="perp">Perpetuals</option>
          <option value="stock">Stocks & ETFs</option>
          <option value="commodity">Commodities</option>
        </select>
        <Legend scale={scale} />
      </div>

      {isError && (
        <p role="alert" className="rounded-md border border-down/40 bg-down/10 px-3 py-2 text-sm">
          Market data is unavailable right now. Retrying…
        </p>
      )}

      <div
        ref={ref}
        className="relative min-h-[28rem] flex-1 overflow-hidden rounded-lg bg-bg"
        onPointerLeave={() => setHover(null)}
      >
        <ul aria-label={`Top ${count} pairs by volume`} className="contents">
          {tiles.map((t) => {
            const r = t.item;
            const change = r[metric];
            // Labels never go below 11px: a tile too small for a readable name stays blank
            // (the hover card has the details). ~0.62em per glyph for the semibold sans.
            const font = Math.max(11, Math.min(28, Math.sqrt(t.w * t.h) / 6));
            const big = t.w - 8 > r.base.length * font * 0.62 && t.h > font * 1.5;
            const pctFont = Math.max(11, font * 0.72);
            const showPct = big && t.h > font * 1.3 + pctFont * 1.4 && t.w - 8 > pctFont * 4.2;
            return (
              <li key={r.ticker} className="contents">
                <Link
                  href={symbolPath(r.ticker)}
                  aria-label={`${r.base}: ${change == null ? 'no data' : formatPct(change)} ${label}, volume $${formatVolume(r.quoteVolume)}`}
                  onPointerMove={(e) => {
                    const box = ref.current!.getBoundingClientRect();
                    setHover({ row: r, x: e.clientX - box.left, y: e.clientY - box.top });
                  }}
                  onFocus={() => setHover({ row: r, x: t.x + t.w / 2, y: t.y + t.h / 2 })}
                  onBlur={() => setHover(null)}
                  className="absolute flex flex-col items-center justify-center overflow-hidden rounded-[3px] text-center leading-tight text-white outline-offset-[-2px] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-white"
                  style={{
                    // 2px surface gap between tiles.
                    left: t.x + 1,
                    top: t.y + 1,
                    width: Math.max(0, t.w - 2),
                    height: Math.max(0, t.h - 2),
                    background: heatColor(change, scale),
                    fontSize: font,
                  }}
                >
                  {big && <span className="font-semibold">{r.base}</span>}
                  {showPct && (
                    <span className="tabular-nums opacity-90" style={{ fontSize: pctFont }}>
                      {change == null ? '—' : formatPct(change)}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
        {hover && <HoverCard {...hover} bounds={size} />}
      </div>
    </div>
  );
}

function Legend({ scale }: { scale: number }) {
  const stops = [-1, -0.5, -0.125, 0, 0.125, 0.5, 1].map((t) => heatColor(t * scale, scale));
  return (
    <figure
      className="ml-auto flex flex-col gap-0.5 text-2xs text-fg-muted"
      aria-label="Color scale"
    >
      <div
        className="h-2.5 w-56 rounded-sm"
        style={{ background: `linear-gradient(to right, ${stops.join(', ')})` }}
      />
      <figcaption className="flex justify-between tabular-nums">
        <span>≤ −{scale}%</span>
        <span>0%</span>
        <span>≥ +{scale}%</span>
      </figcaption>
    </figure>
  );
}

function HoverCard({
  row: r,
  x,
  y,
  bounds,
}: {
  row: ScreenerRow;
  x: number;
  y: number;
  bounds: { w: number; h: number };
}) {
  const W = 224;
  const left = x + 16 + W > bounds.w ? x - 16 - W : x + 16;
  const top = Math.min(Math.max(8, y - 20), Math.max(8, bounds.h - 170));
  const line = (k: string, v: React.ReactNode) => (
    <div className="flex justify-between gap-3">
      <span className="text-fg-muted">{k}</span>
      <span className="tabular-nums">{v}</span>
    </div>
  );
  const chg = (v: number | null) =>
    v == null ? (
      '—'
    ) : (
      <span className={v > 0 ? 'text-up' : v < 0 ? 'text-down' : ''}>{formatPct(v)}</span>
    );
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 rounded-md border border-border bg-surface-raised p-2.5 text-xs shadow-lg"
      style={{ left, top, width: W }}
    >
      <div className="mb-1.5 flex items-baseline justify-between">
        <span className="font-mono text-sm font-semibold">
          {r.assetClass === 'crypto' || r.assetClass === 'futures'
            ? `${r.base}/${r.quote}`
            : r.base}
        </span>
        <span className="tabular-nums">{formatPrice(r.price, r.pricePrecision)}</span>
      </div>
      {line('24h', chg(r.changePct))}
      {line('1W', chg(r.changeWeekPct))}
      {line('1M', chg(r.changeMonthPct))}
      {line('Volume 24h', `$${formatVolume(r.quoteVolume)}`)}
      {line('Rank', r.rank ?? '—')}
    </div>
  );
}
