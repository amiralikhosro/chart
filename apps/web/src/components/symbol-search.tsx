'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import type { ScreenerQuery } from '@repo/types';
import { useModal } from '@/lib/use-modal';
import { CoinIcon } from '@/components/coin-icon';
import { searchSymbols } from '@/lib/api';
import { fetchExchanges } from '@/lib/markets-api';
import { symbolOf } from '@/lib/format';
import { EXCHANGE_DETAIL } from '@/lib/search-options';
import { useWorkspace } from '@/lib/store';
import { SearchSelect } from './search-select';

export function SymbolSearch() {
  const searchOpen = useWorkspace((s) => s.searchOpen);
  const searchMode = useWorkspace((s) => s.searchMode);
  const setSearchOpen = useWorkspace((s) => s.setSearchOpen);
  const setTicker = useWorkspace((s) => s.setTicker);
  const addCompare = useWorkspace((s) => s.addCompare);
  const addToWatchlist = useWorkspace((s) => s.addToWatchlist);
  const [q, setQ] = useState('');
  // Provider filter; '' = every exchange.
  const [exchange, setExchange] = useState('');
  // Market filter; '' = a mix of markets so stocks and commodities are visible.
  const [market, setMarket] = useState<ScreenerQuery['market']>();
  const exchanges = useQuery({
    queryKey: ['exchanges'],
    queryFn: ({ signal }) => fetchExchanges(signal),
    enabled: searchOpen,
    staleTime: 300_000,
  });
  const [active, setActive] = useState(0);
  // Enter pressed before results for the current query arrived: pick the top hit when they do.
  const [pendingEnter, setPendingEnter] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModal(dialogRef, () => setSearchOpen(false), searchOpen);

  const results = useQuery({
    queryKey: ['symbols', q, exchange, market],
    queryFn: ({ signal }) => searchSymbols(q, signal, exchange || undefined, 30, market),
    enabled: searchOpen,
    placeholderData: (prev) => prev,
  });
  const items = results.data ?? [];
  const choose = (ticker: string) => {
    if (searchMode === 'compare') addCompare(ticker);
    else if (searchMode === 'watchlist') {
      addToWatchlist(ticker);
      setSearchOpen(false);
    } else setTicker(ticker);
  };
  const settled = results.isSuccess && !results.isPlaceholderData && !results.isFetching;

  useEffect(() => {
    if (!pendingEnter || !settled) return;
    setPendingEnter(false);
    if (items[0]) choose(items[0].ticker);
  }, [pendingEnter, settled, items, choose]);

  // Typing anywhere (outside inputs) opens search pre-filled; ⌘K / Ctrl+K toggles it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // Typing into any control, or inside an open dialog, is not "start a symbol search".
      const typing = target?.closest(
        'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]',
      );
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(!useWorkspace.getState().searchOpen);
      } else if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && /^[a-z0-9]$/i.test(e.key)) {
        // The input gets focus before the key's default text insertion; seed the query
        // ourselves and suppress the insertion so the character isn't typed twice.
        e.preventDefault();
        setQ(e.key.toUpperCase());
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setSearchOpen]);

  useEffect(() => {
    if (searchOpen) inputRef.current?.focus();
    else setQ('');
    setActive(0);
    setPendingEnter(false);
  }, [searchOpen]);

  if (!searchOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-start justify-center bg-black/40 pt-[12vh]"
      onMouseDown={(e) => e.target === e.currentTarget && setSearchOpen(false)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Symbol search"
        className="w-[min(560px,92vw)] overflow-hidden rounded-lg border border-border bg-surface shadow-menu"
      >
        <div className="flex items-center border-b border-border">
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => {
              setQ(e.target.value.toUpperCase());
              setActive(0);
              setPendingEnter(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSearchOpen(false);
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, items.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === 'Enter') {
                // Picking closes the dialog and focus returns to the button that opened it:
                // without this the same Enter would "click" that button and reopen search.
                e.preventDefault();
                if (settled && items[active]) choose(items[active].ticker);
                else setPendingEnter(true);
              }
            }}
            placeholder={
              searchMode === 'compare'
                ? 'Compare with…'
                : searchMode === 'watchlist'
                  ? 'Add to watchlist…'
                  : 'Search symbol'
            }
            aria-label="Search symbol"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={items[active] ? `${listId}-${active}` : undefined}
            className="min-w-0 flex-1 bg-transparent px-4 py-3 text-base outline-none placeholder:text-fg-muted"
          />
          <SearchSelect
            label={`Provider: ${exchange || 'all'}`}
            value={exchange}
            options={[
              { value: '', label: 'All providers' },
              ...(exchanges.data ?? []).map((x) => ({
                value: x.id,
                label: x.id,
                detail: EXCHANGE_DETAIL[x.id],
                trailing: (
                  <span className="font-mono text-xs tabular-nums text-fg-muted">{x.symbols}</span>
                ),
              })),
            ]}
            onChange={(id) => {
              setExchange(id);
              setActive(0);
              inputRef.current?.focus();
            }}
            placeholder="Search providers"
            className="mr-3"
          >
            {exchange || 'All providers'}
          </SearchSelect>
        </div>
        <div
          role="tablist"
          aria-label="Market"
          className="flex gap-1 overflow-x-auto border-b border-border px-3 py-1.5"
        >
          {(
            [
              ['', 'All'],
              ['stock', 'Stocks'],
              ['commodity', 'Commodities'],
              ['forex', 'Forex'],
              ['index', 'Indices'],
              ['spot', 'Crypto'],
              ['perp', 'Perps'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id || 'all-markets'}
              type="button"
              role="tab"
              aria-selected={(market ?? '') === id}
              onClick={() => {
                setMarket(id || undefined);
                setActive(0);
                inputRef.current?.focus();
              }}
              className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs ${
                (market ?? '') === id
                  ? 'border-accent bg-accent/15 text-fg'
                  : 'border-border text-fg-muted hover:text-fg'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <ul id={listId} role="listbox" className="max-h-[50vh] overflow-y-auto py-1">
          {items.map((s, i) => (
            <li
              key={s.ticker}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(s.ticker)}
              className={`flex cursor-pointer items-center gap-3 px-4 py-2 text-sm ${
                i === active ? 'bg-surface-raised' : ''
              }`}
            >
              <CoinIcon ticker={s.ticker} size={20} />
              <span className="w-28 font-mono font-semibold">{symbolOf(s.ticker)}</span>
              <span className="flex-1 truncate text-fg-muted">{s.name}</span>
              {s.assetClass !== 'crypto' && (
                <span className="rounded bg-accent/15 px-1.5 py-0.5 text-2xs font-medium text-accent">
                  {s.assetClass === 'futures'
                    ? 'PERP'
                    : s.assetClass === 'stock'
                      ? 'STOCK'
                      : s.assetClass === 'etf'
                        ? 'ETF'
                        : s.assetClass === 'forex'
                          ? 'FX'
                          : s.assetClass === 'commodity'
                            ? 'FUT'
                            : 'INDEX'}
                </span>
              )}
              <span className="rounded bg-surface-raised px-1.5 py-0.5 text-2xs font-medium text-fg-muted">
                {s.exchange}
              </span>
              <button
                type="button"
                className="rounded px-1.5 text-fg-muted hover:bg-bg hover:text-fg"
                aria-label={`Add ${symbolOf(s.ticker)} on ${s.exchange} to watchlist`}
                onClick={(e) => {
                  e.stopPropagation();
                  addToWatchlist(s.ticker);
                }}
              >
                +
              </button>
            </li>
          ))}
          {results.isSuccess && items.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-fg-muted">No symbols match “{q}”</li>
          )}
          {results.isError && (
            <li className="px-4 py-6 text-center text-sm text-down">Search is unavailable</li>
          )}
        </ul>
      </div>
    </div>
  );
}
