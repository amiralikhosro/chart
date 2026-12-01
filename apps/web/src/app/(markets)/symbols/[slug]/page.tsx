import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PerformancePeriod, type SymbolOverview } from '@repo/types';
import { CoinIcon } from '@/components/coin-icon';
import { PriceHistory } from '@/components/price-history';
import { chartPath, fetchDailyBars, fetchOverview, slugToTicker } from '@/lib/markets-api';

// Server-rendered and cached: crawlable pages that stay fresh within half a minute.
export const revalidate = 30;

interface Props {
  params: Promise<{ slug: string }>;
}

const LOCALE = 'en-US'; // server-rendered text: fixed locale, no hydration drift

const price = (v: number | null | undefined, digits: number) =>
  v == null
    ? '—'
    : v.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const compact = (v: number | null | undefined) =>
  v == null
    ? '—'
    : Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 2 }).format(v);
const pct = (v: number | null | undefined) =>
  v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
const tone = (v: number | null | undefined) =>
  v == null || v === 0 ? 'text-fg-muted' : v > 0 ? 'text-up' : 'text-down';

/** Null only for an unknown symbol; an API failure throws to the error page (with retry). */
async function load(slug: string): Promise<SymbolOverview | null> {
  return fetchOverview(slugToTicker(slug));
}

const marketLabel = (o: SymbolOverview) => (o.market === 'perp' ? 'Perpetual' : 'Spot');

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const o = await load((await params).slug);
  if (!o) return { title: 'Symbol not found · Charting Platform' };
  const p = o.stats ? ` ${price(o.stats.price, o.pricePrecision)} ${o.quote}` : '';
  return {
    title: `${o.base}/${o.quote}${o.market === 'perp' ? ' perpetual' : ''} price${p} · Charting Platform`,
    description: `Live ${o.base} to ${o.quote} price, chart, 24h range and volume, and ${o.base} performance over 1 week to 1 year on ${o.exchange}.`,
  };
}

export default async function SymbolPage({ params }: Props) {
  const { slug } = await params;
  const o = await load(slug);
  if (!o) notFound();
  const bars = await fetchDailyBars(o.ticker).catch(() => []);
  const d = o.pricePrecision;
  const s = o.stats;

  const stats: [string, string][] = [
    ['24h high', price(s?.high, d)],
    ['24h low', price(s?.low, d)],
    [`24h volume (${o.base})`, compact(s?.volume)],
    [`24h volume (${o.quote})`, compact(s?.quoteVolume)],
    ['52-week high', price(o.high52w, d)],
    ['52-week low', price(o.low52w, d)],
    ['All-time high*', price(o.allTimeHigh, d)],
    ['Volume rank', o.rank ? `#${o.rank}` : '—'],
    ...(o.funding
      ? ([
          ['Funding rate', `${(o.funding.rate * 100).toFixed(4)}%`],
          [
            'Next funding',
            o.funding.nextTime
              ? new Date(o.funding.nextTime * 1000).toISOString().slice(11, 16) + ' UTC'
              : '—',
          ],
        ] as [string, string][])
      : []),
  ];

  return (
    <article className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6">
      <nav aria-label="Breadcrumb" className="text-sm text-fg-muted">
        <Link href="/screener" className="hover:text-fg">
          Screener
        </Link>
        <span aria-hidden> › </span>
        <span aria-current="page">
          {o.base}/{o.quote}
        </span>
      </nav>

      <header className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <CoinIcon base={o.base} size={40} />
        <div>
          <h1 className="text-2xl font-semibold">
            {o.base} <span className="text-fg-muted">/ {o.quote}</span>
          </h1>
          <p className="text-sm text-fg-muted">
            {o.exchange} · {marketLabel(o)}
            {!o.tracked && ' · not updating'}
          </p>
        </div>
        <div className="flex items-baseline gap-3 tabular-nums">
          <span className="text-3xl font-semibold" data-testid="symbol-price">
            {price(s?.price, d)}
          </span>
          <span className={`text-lg ${tone(s?.changePct)}`}>{pct(s?.changePct)}</span>
          <span className="text-sm text-fg-muted">24h</span>
        </div>
        <Link
          href={chartPath(o.ticker)}
          className="ml-auto rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg hover:bg-accent/90"
        >
          Open chart
        </Link>
      </header>

      <section
        aria-labelledby="history-h"
        className="rounded-lg border border-border bg-surface p-4"
      >
        <h2 id="history-h" className="mb-2 text-sm font-medium text-fg-muted">
          Daily close, last year
        </h2>
        <PriceHistory
          times={bars.map((b) => b.time)}
          closes={bars.map((b) => b.close)}
          precision={d}
        />
      </section>

      <section aria-labelledby="perf-h">
        <h2 id="perf-h" className="mb-2 text-sm font-medium text-fg-muted">
          Performance
        </h2>
        <dl className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {PerformancePeriod.options.map((k) => (
            <div key={k} className="rounded-lg border border-border px-3 py-2 text-center">
              <dt className="text-xs text-fg-muted">{k}</dt>
              <dd className={`text-sm font-medium tabular-nums ${tone(o.performance[k])}`}>
                {pct(o.performance[k])}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="stats-h">
        <h2 id="stats-h" className="mb-2 text-sm font-medium text-fg-muted">
          Key statistics
        </h2>
        <dl className="grid grid-cols-2 gap-x-6 sm:grid-cols-4">
          {stats.map(([k, v]) => (
            <div key={k} className="flex justify-between border-b border-border py-2 text-sm">
              <dt className="text-fg-muted">{k}</dt>
              <dd className="tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        {o.historyStart && (
          <p className="mt-2 text-xs text-fg-muted">
            * Since stored history begins (
            {new Date(o.historyStart * 1000).toLocaleDateString(LOCALE, {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              timeZone: 'UTC',
            })}
            ).
          </p>
        )}
      </section>

      <section aria-labelledby="about-h" className="text-sm leading-relaxed text-fg-muted">
        <h2 id="about-h" className="mb-1 font-medium text-fg">
          About {o.base}/{o.quote}
        </h2>
        <p>
          {o.market === 'perp'
            ? `${o.base}/${o.quote} perpetual is the ${o.exchange} USDT-margined perpetual swap on ${o.base}: no expiry, with periodic funding between longs and shorts.`
            : `${o.base}/${o.quote} is the ${o.exchange} spot market for ${o.base} priced in ${o.quote}.`}
          {s &&
            ` It last traded at ${price(s.price, d)} ${o.quote}, ${pct(s.changePct)} over 24 hours, on ${compact(s.quoteVolume)} ${o.quote} of volume.`}{' '}
          Open the chart for every interval from one minute to one month, indicators, drawing tools,
          alerts and scripts.
        </p>
      </section>
    </article>
  );
}
