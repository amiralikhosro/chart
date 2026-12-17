'use client';

import { memo, useState } from 'react';
import type { Quote } from '@repo/types';
import { fetchQuotes } from '@/lib/api';
import { autoPrecision, exchangeOf, formatPct, formatPrice, symbolOf } from '@/lib/format';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspace } from '@/lib/store';
import { useToasts } from '@/lib/toasts';
import { useLiveQuotes } from '@/lib/use-quotes';
import { CoinIcon } from './coin-icon';
import { UiIcon } from './ui-icons';

export function Watchlist() {
  const { watchlist, ticker, setTicker, removeFromWatchlist, setSearchOpen } = useWorkspace(
    useShallow((s) => ({
      watchlist: s.watchlist,
      ticker: s.ticker,
      setTicker: s.setTicker,
      removeFromWatchlist: s.removeFromWatchlist,
      setSearchOpen: s.setSearchOpen,
    })),
  );
  const quote = useLiveQuotes(watchlist);

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Watchlist">
      <div className="flex items-center gap-1 px-3 py-1.5">
        <WatchlistPicker />
        <button
          type="button"
          onClick={() => setSearchOpen(true, 'watchlist')}
          className="ml-auto grid size-8 place-items-center rounded text-fg-muted hover:bg-surface-raised hover:text-fg"
          aria-label="Add symbol"
          title="Add symbol"
        >
          <UiIcon name="plus" />
        </button>
      </div>
      <div className="grid grid-cols-[1fr_auto_auto] px-3 pb-1 text-2xs text-fg-muted">
        <span>Symbol</span>
        <span className="w-24 text-right">Last</span>
        <span className="w-16 text-right">Chg%</span>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {watchlist.map((t) => (
          <WatchlistRow
            key={t}
            ticker={t}
            quote={quote(t)}
            active={t === ticker}
            onPick={setTicker}
            onRemove={removeFromWatchlist}
          />
        ))}
      </ul>
    </section>
  );
}

/** One row; memoized so a quote flush only re-renders the rows whose quote changed. */
const WatchlistRow = memo(function WatchlistRow({
  ticker: t,
  quote: q,
  active,
  onPick,
  onRemove,
}: {
  ticker: string;
  quote: Quote | undefined;
  active: boolean;
  onPick: (ticker: string) => void;
  onRemove: (ticker: string) => void;
}) {
  const tone = !q ? 'text-fg-muted' : q.changePct >= 0 ? 'text-up' : 'text-down';
  return (
    <li className="group relative">
      <button
        type="button"
        onClick={() => onPick(t)}
        aria-current={active}
        className={`grid w-full grid-cols-[auto_1fr_auto_auto] items-center gap-x-2 px-3 py-2 text-left text-sm hover:bg-surface-raised ${
          active ? 'bg-surface-raised' : ''
        }`}
      >
        <CoinIcon ticker={t} size={20} />
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="truncate font-medium">{symbolOf(t).replace(/\.P$/, '')}</span>
          <span className="truncate text-2xs text-fg-muted">
            {exchangeOf(t)}
            {t.endsWith('.P') && <span className="ml-1 text-accent">PERP</span>}
          </span>
        </span>
        <span className="w-24 text-right font-mono tabular-nums" data-testid={`last-${t}`}>
          {q ? formatPrice(q.price, q.pricePrecision ?? autoPrecision(q.price)) : '—'}
        </span>
        <span className={`w-16 text-right font-mono tabular-nums ${tone}`}>
          {q ? formatPct(q.changePct) : '—'}
        </span>
      </button>
      <button
        type="button"
        onClick={() => onRemove(t)}
        aria-label={`Remove ${symbolOf(t)} on ${exchangeOf(t)}`}
        className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded bg-surface-raised text-fg-muted opacity-0 hover:text-down focus-visible:opacity-100 group-hover:opacity-100"
      >
        <UiIcon name="close" size={14} />
      </button>
    </li>
  );
});

type Edit = { kind: 'new' | 'rename' | 'import'; value: string } | null;

/**
 * Adds the "EXCHANGE:SYMBOL" entries in `text` (comma, space or line separated) that the
 * server knows; unknown ones are reported, never added as dead rows.
 */
async function importSymbols(text: string) {
  const found = [...new Set(text.toUpperCase().match(/[A-Z0-9_]+:[A-Z0-9._-]+/g) ?? [])];
  const toasts = useToasts.getState();
  if (!found.length) {
    toasts.push({
      title: 'Nothing to import',
      body: 'Use EXCHANGE:SYMBOL, e.g. BINANCE:BTCUSDT',
      tone: 'error',
    });
    return;
  }
  try {
    const known = new Set<string>();
    for (let i = 0; i < found.length; i += 100) {
      for (const q of await fetchQuotes(found.slice(i, i + 100))) known.add(q.ticker);
    }
    const ok = found.filter((t) => known.has(t));
    const ws = useWorkspace.getState();
    ok.forEach((t) => ws.addToWatchlist(t));
    const skipped = found.filter((t) => !known.has(t));
    toasts.push({
      title: `Imported ${ok.length} symbol${ok.length === 1 ? '' : 's'}`,
      body: skipped.length
        ? `Unknown, skipped: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? '…' : ''}`
        : '',
      tone: ok.length ? 'info' : 'error',
    });
  } catch {
    toasts.push({
      title: 'Import failed',
      body: 'Market data is unavailable; try again',
      tone: 'error',
    });
  }
}

/** Choose, create, rename, delete, import and export watchlists. */
function WatchlistPicker() {
  const lists = useWorkspace((s) => s.watchlists);
  const active = useWorkspace((s) => s.activeWatchlist);
  const symbols = useWorkspace((s) => s.watchlist);
  const ws = useWorkspace.getState;
  const [edit, setEdit] = useState<Edit>(null);
  const current = lists.find((l) => l.id === active);

  const commit = () => {
    if (!edit) return;
    const v = edit.value.trim();
    if (edit.kind === 'new' && v) ws().createWatchlist(v.slice(0, 40));
    if (edit.kind === 'rename' && v && current) ws().renameWatchlist(current.id, v.slice(0, 40));
    if (edit.kind === 'import') void importSymbols(v);
    setEdit(null);
  };
  const exportList = async () => {
    try {
      await navigator.clipboard.writeText(symbols.join(','));
      useToasts
        .getState()
        .push({ title: 'Copied', body: `${symbols.length} symbols`, tone: 'info' });
    } catch {
      useToasts.getState().push({ title: 'Copy failed', tone: 'error' });
    }
  };

  if (edit) {
    return (
      <form
        className="flex flex-1 items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          commit();
        }}
      >
        <input
          autoFocus
          aria-label={edit.kind === 'import' ? 'Symbols to import' : 'Watchlist name'}
          placeholder={edit.kind === 'import' ? 'BINANCE:BTCUSDT, LBANK:ETHUSDT…' : 'Name'}
          value={edit.value}
          onChange={(e) => setEdit({ ...edit, value: e.target.value })}
          onKeyDown={(e) => e.key === 'Escape' && setEdit(null)}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg px-2 text-xs outline-none focus:border-accent"
        />
        <button
          type="submit"
          className="h-8 rounded px-2 text-xs text-accent hover:bg-surface-raised"
        >
          OK
        </button>
      </form>
    );
  }
  const small =
    'grid h-8 min-w-8 place-items-center rounded px-1.5 text-xs text-fg-muted hover:bg-surface-raised hover:text-fg';
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <select
        aria-label="Watchlist"
        value={active}
        onChange={(e) => ws().selectWatchlist(e.target.value)}
        className="h-8 min-w-0 max-w-[11rem] truncate rounded-md border border-transparent bg-transparent px-1 text-xs font-medium hover:border-border"
      >
        {lists.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name} ({l.symbols.length})
          </option>
        ))}
      </select>
      <button
        type="button"
        className={small}
        title="New watchlist"
        aria-label="New watchlist"
        onClick={() => setEdit({ kind: 'new', value: '' })}
      >
        New
      </button>
      <button
        type="button"
        className={small}
        title="Rename"
        aria-label="Rename watchlist"
        onClick={() => setEdit({ kind: 'rename', value: current?.name ?? '' })}
      >
        <UiIcon name="edit" />
      </button>
      <button
        type="button"
        className={small}
        title="Import symbols"
        aria-label="Import symbols"
        onClick={() => setEdit({ kind: 'import', value: '' })}
      >
        <UiIcon name="import" />
      </button>
      <button
        type="button"
        className={small}
        title="Copy symbols"
        aria-label="Export symbols"
        onClick={() => void exportList()}
      >
        <UiIcon name="export" />
      </button>
      {lists.length > 1 && (
        <button
          type="button"
          className={small}
          title="Delete this watchlist"
          aria-label="Delete watchlist"
          onClick={() => current && ws().deleteWatchlist(current.id)}
        >
          <UiIcon name="close" />
        </button>
      )}
    </div>
  );
}
