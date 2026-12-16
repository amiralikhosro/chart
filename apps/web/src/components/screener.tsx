'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { ScreenerQuery, type ScreenerRow, type ScreenerSort } from '@repo/types';
import { formatPct, formatPrice, formatVolume } from '@/lib/format';
import {
  chartPath,
  fetchExchanges,
  fetchScreener,
  screenerSearch,
  symbolPath,
} from '@/lib/markets-api';
import {
  DEFAULT_COLUMNS,
  MAX_SCREENS,
  SCREENER_COLUMNS,
  type ScreenerColumn,
  useScreenerPrefs,
} from '@/lib/screener-prefs';
import { CoinIcon } from './coin-icon';
import { UiIcon } from './ui-icons';

const PAGE = 100;

interface Column {
  key: ScreenerColumn;
  label: string;
  sort?: ScreenerSort;
  align?: 'right';
  cell: (r: ScreenerRow) => React.ReactNode;
}

function Change({ value }: { value: number | null }) {
  if (value == null) return <span className="text-fg-muted">—</span>;
  const tone = value > 0 ? 'text-up' : value < 0 ? 'text-down' : 'text-fg-muted';
  return <span className={tone}>{formatPct(value)}</span>;
}

const ALL_COLUMNS: Column[] = [
  {
    key: 'name',
    label: 'Symbol',
    sort: 'name',
    cell: (r) => (
      <Link
        href={symbolPath(r.ticker)}
        className="inline-flex items-center gap-2 font-mono font-semibold hover:text-accent"
      >
        <CoinIcon base={r.base} size={20} />
        <span>
          {r.base}
          {(r.assetClass === 'crypto' || r.assetClass === 'futures') && (
            <span className="font-normal text-fg-muted">/{r.quote}</span>
          )}
          {r.market === 'perp' && (
            <span className="ml-1.5 rounded bg-accent/15 px-1 font-sans text-2xs font-medium text-accent">
              PERP
            </span>
          )}
          <span className="ml-1.5 rounded bg-surface-raised px-1 font-sans text-2xs font-normal text-fg-muted">
            {r.exchange}
          </span>
        </span>
      </Link>
    ),
  },
  {
    key: 'price',
    label: 'Price',
    sort: 'price',
    align: 'right',
    cell: (r) => formatPrice(r.price, r.pricePrecision),
  },
  {
    key: 'change',
    label: 'Chg 24h',
    sort: 'change',
    align: 'right',
    cell: (r) => <Change value={r.changePct} />,
  },
  {
    key: 'week',
    label: 'Chg 1W',
    sort: 'changeWeek',
    align: 'right',
    cell: (r) => <Change value={r.changeWeekPct} />,
  },
  {
    key: 'month',
    label: 'Chg 1M',
    sort: 'changeMonth',
    align: 'right',
    cell: (r) => <Change value={r.changeMonthPct} />,
  },
  {
    key: 'm3',
    label: 'Chg 3M',
    sort: 'change3M',
    align: 'right',
    cell: (r) => <Change value={r.change3MPct} />,
  },
  {
    key: 'ytd',
    label: 'Chg YTD',
    sort: 'changeYtd',
    align: 'right',
    cell: (r) => <Change value={r.changeYtdPct} />,
  },
  {
    key: 'year',
    label: 'Chg 1Y',
    sort: 'changeYear',
    align: 'right',
    cell: (r) => <Change value={r.changeYearPct} />,
  },
  {
    key: 'high',
    label: 'High 24h',
    align: 'right',
    cell: (r) => formatPrice(r.high, r.pricePrecision),
  },
  {
    key: 'low',
    label: 'Low 24h',
    align: 'right',
    cell: (r) => formatPrice(r.low, r.pricePrecision),
  },
  {
    key: 'range',
    label: 'Range 24h',
    sort: 'range',
    align: 'right',
    cell: (r) => (r.low > 0 ? `${(((r.high - r.low) / r.low) * 100).toFixed(2)}%` : '—'),
  },
  {
    key: 'volume',
    label: 'Volume 24h',
    sort: 'volume',
    align: 'right',
    cell: (r) => `$${formatVolume(r.quoteVolume)}`,
  },
  {
    key: 'relVolume',
    label: 'Rel vol',
    sort: 'relVolume',
    align: 'right',
    cell: (r) =>
      r.relVolume == null ? (
        <span className="text-fg-muted">—</span>
      ) : (
        <span className={r.relVolume >= 2 ? 'font-semibold text-accent' : ''}>
          {r.relVolume.toFixed(2)}×
        </span>
      ),
  },
];

ALL_COLUMNS.push({
  key: 'funding',
  label: 'Funding',
  sort: 'funding',
  align: 'right',
  cell: (r) =>
    r.fundingRate == null ? (
      <span className="text-fg-muted">—</span>
    ) : (
      <span className={r.fundingRate > 0 ? 'text-up' : r.fundingRate < 0 ? 'text-down' : ''}>
        {(r.fundingRate * 100).toFixed(4)}%
      </span>
    ),
});

const COLUMN_LABEL = Object.fromEntries(ALL_COLUMNS.map((c) => [c.key, c.label])) as Record<
  ScreenerColumn,
  string
>;

const PRESETS: { label: string; params: Partial<ScreenerQuery> }[] = [
  { label: 'Most traded', params: { sort: 'volume', dir: 'desc' } },
  { label: 'Gainers', params: { sort: 'change', dir: 'desc', minChange: 0 } },
  { label: 'Losers', params: { sort: 'change', dir: 'asc', maxChange: 0 } },
  { label: 'Most volatile', params: { sort: 'range', dir: 'desc' } },
  { label: 'Weekly leaders', params: { sort: 'changeWeek', dir: 'desc' } },
  { label: 'Unusual volume', params: { sort: 'relVolume', dir: 'desc' } },
];

const REL_VOLUME_FLOORS = [
  { label: 'Any rel vol', value: undefined },
  { label: 'Rel vol ≥ 1.5×', value: 1.5 },
  { label: 'Rel vol ≥ 2×', value: 2 },
  { label: 'Rel vol ≥ 3×', value: 3 },
];

const VOLUME_FLOORS = [
  { label: 'Any volume', value: undefined },
  { label: '≥ $1M', value: 1e6 },
  { label: '≥ $10M', value: 1e7 },
  { label: '≥ $100M', value: 1e8 },
];

/** Query state lives in the URL so a screen can be shared and survives reloads. */
function useScreenerParams() {
  const search = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const parsed = ScreenerQuery.safeParse(Object.fromEntries(search));
  const params: ScreenerQuery = parsed.success ? parsed.data : ScreenerQuery.parse({});
  const set = (next: Partial<ScreenerQuery>, reset = true) => {
    // Merge into the live URL, not this render's params: two quick changes (a preset, then
    // a search) must not resurrect what the first one removed.
    const live = ScreenerQuery.safeParse(
      Object.fromEntries(new URLSearchParams(window.location.search)),
    );
    const current = live.success ? live.data : params;
    const merged: Partial<ScreenerQuery> = { ...current, ...next, ...(reset ? { offset: 0 } : {}) };
    // Defaults stay out of the URL.
    const defaults = ScreenerQuery.parse({});
    for (const k of Object.keys(merged) as (keyof ScreenerQuery)[]) {
      if (merged[k] === defaults[k]) delete merged[k];
    }
    const qs = screenerSearch(merged);
    router.replace(qs ? `${path}?${qs}` : path, { scroll: false });
  };
  /** Replaces the whole state with a saved query string. */
  const load = (qs: string) => router.replace(qs ? `${path}?${qs}` : path, { scroll: false });
  return { params, set, load };
}

export function Screener() {
  const { params, set, load } = useScreenerParams();
  const [query, setQuery] = useState(params.q);
  // Prefs come from localStorage: render the defaults until mounted so SSR markup matches.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const prefColumns = useScreenerPrefs((s) => s.columns);
  const chosen = mounted ? prefColumns : DEFAULT_COLUMNS;
  // Funding only means something for perpetuals: shown whenever the screen is perps-only.
  const visible =
    params.market === 'perp' && !chosen.includes('funding') ? [...chosen, 'funding'] : chosen;
  const COLUMNS = ALL_COLUMNS.filter((c) => visible.includes(c.key));
  const exchanges = useQuery({
    queryKey: ['exchanges'],
    queryFn: ({ signal }) => fetchExchanges(signal),
    staleTime: 300_000,
  });
  const { data, isError, isFetching } = useQuery({
    queryKey: ['screener', params],
    queryFn: ({ signal }) => fetchScreener({ ...params, limit: PAGE }, signal),
    refetchInterval: 5_000,
    placeholderData: keepPreviousData,
  });
  const activePreset = useMemo(
    () =>
      PRESETS.findIndex(
        (p) =>
          (Object.keys(p.params) as (keyof ScreenerQuery)[]).every(
            (k) => params[k] === p.params[k],
          ) &&
          params.minChange === p.params.minChange &&
          params.maxChange === p.params.maxChange,
      ),
    [params],
  );
  const total = data?.total ?? 0;
  const page = Math.floor(params.offset / PAGE);

  const toggleSort = (sort: ScreenerSort) =>
    set({ sort, dir: params.sort === sort && params.dir === 'desc' ? 'asc' : 'desc' });

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 px-4 py-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-xl font-semibold">Market screener</h1>
        <p className="text-sm text-fg-muted">
          {data ? `${total} symbols` : 'Loading…'} ·{' '}
          {params.market === 'perp'
            ? 'perpetuals'
            : params.market === 'spot'
              ? 'crypto spot'
              : params.market === 'stock'
                ? 'stocks & ETFs'
                : params.market === 'forex'
                  ? 'forex'
                  : params.market === 'index'
                    ? 'indices'
                    : params.market === 'commodity'
                      ? 'commodities'
                      : 'all markets'}{' '}
          · {params.exchange ?? 'all exchanges'} · updates every 5s
        </p>
        {mounted && (
          <div className="ml-auto self-center">
            <ScreenTools
              onLoad={(qs) => {
                load(qs);
                setQuery(new URLSearchParams(qs).get('q') ?? '');
              }}
            />
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Presets" className="flex flex-wrap gap-1">
          {PRESETS.map((p, i) => (
            <button
              key={p.label}
              type="button"
              aria-pressed={i === activePreset}
              onClick={() => set({ minChange: undefined, maxChange: undefined, ...p.params })}
              className={`h-8 rounded-md border px-2.5 text-sm ${
                i === activePreset
                  ? 'border-accent bg-accent/15 text-fg'
                  : 'border-border text-fg-muted hover:bg-surface-raised hover:text-fg'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <form
          className="flex flex-wrap items-center gap-2 sm:ml-auto"
          onSubmit={(e) => {
            e.preventDefault();
            set({ q: query.trim() });
          }}
        >
          <input
            type="search"
            aria-label="Search symbols"
            placeholder="Search…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (e.target.value === '') set({ q: '' });
            }}
            onBlur={() => query.trim() !== params.q && set({ q: query.trim() })}
            className="h-8 w-40 rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent"
          />
          <select
            aria-label="Exchange"
            value={params.exchange ?? ''}
            onChange={(e) => set({ exchange: e.target.value || undefined })}
            className="h-8 rounded-md border border-border bg-bg px-1 text-sm"
          >
            <option value="">All exchanges</option>
            {exchanges.data?.map((x) => (
              <option key={x.id} value={x.id}>
                {x.id} ({x.symbols})
              </option>
            ))}
          </select>
          <select
            aria-label="Market"
            value={params.market ?? ''}
            onChange={(e) =>
              set({ market: (e.target.value || undefined) as ScreenerQuery['market'] })
            }
            className="h-8 rounded-md border border-border bg-bg px-1 text-sm"
          >
            <option value="">All markets</option>
            <option value="spot">Crypto spot</option>
            <option value="perp">Perpetuals</option>
            <option value="stock">Stocks & ETFs</option>
            <option value="forex">Forex</option>
            <option value="index">Indices</option>
            <option value="commodity">Commodities</option>
          </select>
          <select
            aria-label="Minimum relative volume"
            value={params.minRelVolume ?? ''}
            onChange={(e) =>
              set({ minRelVolume: e.target.value ? Number(e.target.value) : undefined })
            }
            className="h-8 rounded-md border border-border bg-bg px-1 text-sm"
          >
            {REL_VOLUME_FLOORS.map((v) => (
              <option key={v.label} value={v.value ?? ''}>
                {v.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Minimum 24h volume"
            value={params.minVolume ?? ''}
            onChange={(e) =>
              set({ minVolume: e.target.value ? Number(e.target.value) : undefined })
            }
            className="h-8 rounded-md border border-border bg-bg px-1 text-sm"
          >
            {VOLUME_FLOORS.map((v) => (
              <option key={v.label} value={v.value ?? ''}>
                {v.label}
              </option>
            ))}
          </select>
        </form>
      </div>

      {isError && (
        <p role="alert" className="rounded-md border border-down/40 bg-down/10 px-3 py-2 text-sm">
          Market data is unavailable right now. Retrying…
        </p>
      )}

      <div className="overflow-x-auto rounded-lg border border-border">
        <table
          className="w-full min-w-[56rem] border-collapse text-sm tabular-nums"
          aria-busy={isFetching}
        >
          <thead className="sticky top-0 bg-surface text-xs text-fg-muted">
            <tr>
              <th scope="col" className="w-10 px-3 py-2 text-right font-medium">
                #
              </th>
              {COLUMNS.map((c) => {
                const sorted = c.sort && params.sort === c.sort;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={
                      sorted ? (params.dir === 'asc' ? 'ascending' : 'descending') : undefined
                    }
                    className={`px-3 py-2 font-medium ${c.align === 'right' ? 'text-right' : 'text-left'}`}
                  >
                    {c.sort ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(c.sort!)}
                        className={`inline-flex items-center gap-1 hover:text-fg ${sorted ? 'text-fg' : ''}`}
                      >
                        {c.label}
                        <span aria-hidden className="w-3">
                          {sorted && (
                            <UiIcon
                              name="chevron-down"
                              size={12}
                              className={params.dir === 'asc' ? 'rotate-180' : ''}
                            />
                          )}
                        </span>
                      </button>
                    ) : (
                      c.label
                    )}
                  </th>
                );
              })}
              <th scope="col" className="px-3 py-2">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.rows.map((r, i) => (
              <tr key={r.ticker} className="border-t border-border hover:bg-surface-raised/60">
                <td className="px-3 py-1.5 text-right text-fg-muted">{params.offset + i + 1}</td>
                {COLUMNS.map((c) => (
                  <td
                    key={c.key}
                    className={`px-3 py-1.5 ${c.align === 'right' ? 'text-right' : ''}`}
                  >
                    {c.cell(r)}
                  </td>
                ))}
                <td className="px-3 py-1.5 text-right">
                  <Link
                    href={chartPath(r.ticker)}
                    className="rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-surface hover:text-accent"
                    aria-label={`Open ${r.base} chart`}
                  >
                    Chart
                  </Link>
                </td>
              </tr>
            ))}
            {data && data.rows.length === 0 && (
              <tr>
                <td colSpan={COLUMNS.length + 2} className="px-3 py-8 text-center text-fg-muted">
                  No pairs match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {total > PAGE && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <span className="text-fg-muted">
            {params.offset + 1}–{Math.min(params.offset + PAGE, total)} of {total}
          </span>
          <button
            type="button"
            disabled={page === 0}
            onClick={() => set({ offset: (page - 1) * PAGE }, false)}
            className="h-8 rounded-md border border-border px-2.5 hover:bg-surface-raised disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={params.offset + PAGE >= total}
            onClick={() => set({ offset: (page + 1) * PAGE }, false)}
            className="h-8 rounded-md border border-border px-2.5 hover:bg-surface-raised disabled:opacity-40"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

/** Column picker and saved screens (both kept in this browser). */
function ScreenTools({ onLoad }: { onLoad: (query: string) => void }) {
  const { columns, screens, toggleColumn, setColumns, saveScreen, deleteScreen } =
    useScreenerPrefs();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const menu =
    'absolute right-0 z-20 mt-1 rounded-md border border-border bg-surface p-2 text-sm shadow-lg';
  const trigger =
    'flex h-8 cursor-pointer list-none items-center rounded-md border border-border px-2.5 text-sm text-fg-muted hover:bg-surface-raised hover:text-fg';
  const close = (el: HTMLElement) => el.closest('details')?.removeAttribute('open');

  return (
    <div className="flex items-center gap-2">
      <details className="relative">
        <summary className={trigger}>Columns</summary>
        <div className={`${menu} w-48`} role="group" aria-label="Visible columns">
          {SCREENER_COLUMNS.filter((c) => c !== 'name').map((c) => (
            <label
              key={c}
              className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-surface-raised"
            >
              <input
                type="checkbox"
                checked={columns.includes(c)}
                onChange={() => toggleColumn(c)}
              />
              {COLUMN_LABEL[c]}
            </label>
          ))}
          <button
            type="button"
            onClick={() => setColumns(DEFAULT_COLUMNS)}
            className="mt-1 w-full rounded px-1 py-0.5 text-left text-xs text-fg-muted hover:bg-surface-raised hover:text-fg"
          >
            Reset to default
          </button>
        </div>
      </details>
      <details className="relative">
        <summary className={trigger}>Screens{screens.length ? ` (${screens.length})` : ''}</summary>
        <div className={`${menu} w-64`}>
          {screens.length === 0 && (
            <p className="px-1 py-1 text-xs text-fg-muted">No saved screens yet.</p>
          )}
          <ul aria-label="Saved screens" className="flex flex-col">
            {screens.map((s) => (
              <li key={s.name} className="flex items-center gap-1 rounded hover:bg-surface-raised">
                <button
                  type="button"
                  onClick={(e) => {
                    onLoad(s.query);
                    setColumns(s.columns);
                    close(e.currentTarget);
                  }}
                  className="flex-1 truncate px-1 py-0.5 text-left"
                >
                  {s.name}
                </button>
                <button
                  type="button"
                  aria-label={`Delete screen ${s.name}`}
                  onClick={() => deleteScreen(s.name)}
                  className="grid size-7 place-items-center rounded text-fg-muted hover:text-down"
                >
                  <UiIcon name="close" size={14} />
                </button>
              </li>
            ))}
          </ul>
          <form
            className="mt-2 flex gap-1 border-t border-border pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              const ok = saveScreen({
                name,
                query: window.location.search.replace(/^\?/, ''),
                columns,
              });
              setError(
                ok ? null : name.trim() ? `At most ${MAX_SCREENS} screens` : 'Name it first',
              );
              if (ok) setName('');
            }}
          >
            <input
              aria-label="Screen name"
              placeholder="Save current as…"
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg px-2 outline-none focus:border-accent"
            />
            <button
              type="submit"
              className="h-8 rounded-md border border-border px-2 hover:bg-surface-raised"
            >
              Save
            </button>
          </form>
          {error && <p className="mt-1 px-1 text-xs text-down">{error}</p>}
        </div>
      </details>
    </div>
  );
}
