'use client';

import { useQuery } from '@tanstack/react-query';
import { DepthResponse } from '@repo/types';
import { useAccess } from '@/lib/access';
import { API_URL } from '@/lib/config';
import { autoPrecision, formatPrice, formatVolume } from '@/lib/format';
import { useScriptEditor } from '@/lib/script-editor-state';
import { useWorkspace } from '@/lib/store';
import { useTicketPrefill } from '@/lib/ticket';
import { useSymbol } from '@/lib/use-symbol';

const ROWS = 14;

async function fetchDepth(ticker: string, signal: AbortSignal) {
  const res = await fetch(`${API_URL}/v1/depth?${new URLSearchParams({ ticker })}`, { signal });
  if (!res.ok) throw new Error(`depth ${res.status}`);
  return DepthResponse.parse(await res.json());
}

/** Depth of market for the active symbol: asks over bids with cumulative size bars. */
export function OrderBook() {
  const ticker = useWorkspace((s) => s.ticker);
  const canTrade = useAccess().can('paperTrading');
  const { data, isError } = useQuery({
    queryKey: ['depth', ticker],
    queryFn: ({ signal }) => fetchDepth(ticker, signal),
    refetchInterval: 1000,
    retry: false,
  });
  const known = useSymbol(ticker).data?.pricePrecision;
  const precision = known ?? autoPrecision(data?.asks[0]?.[0] ?? 1);
  const pick = (price: number) => {
    useTicketPrefill.getState().pick(price);
    useScriptEditor.getState().setTab('trading');
  };

  if (isError) return <p className="p-3 text-sm text-fg-muted">No order book for this symbol.</p>;
  if (!data) return <p className="p-3 text-sm text-fg-muted">Loading order book…</p>;

  const asks = data.asks.slice(0, ROWS);
  const bids = data.bids.slice(0, ROWS);
  const cum = (rows: [number, number][]) =>
    rows.map((_, i) => rows.slice(0, i + 1).reduce((s, r) => s + r[1], 0));
  const askCum = cum(asks);
  const bidCum = cum(bids);
  const max = Math.max(askCum.at(-1) ?? 0, bidCum.at(-1) ?? 0) || 1;
  const bestBid = bids[0]?.[0];
  const bestAsk = asks[0]?.[0];
  const spread = bestBid != null && bestAsk != null ? bestAsk - bestBid : null;

  const row = (side: 'ask' | 'bid', [price, size]: [number, number], total: number) => (
    <li key={`${side}${price}`}>
      <button
        type="button"
        onClick={() => pick(price)}
        disabled={!canTrade}
        title={canTrade ? 'Use as limit price' : undefined}
        className="relative grid w-full grid-cols-3 px-3 py-[1px] text-right font-mono text-2xs tabular-nums enabled:hover:bg-surface-raised"
      >
        <span
          aria-hidden
          className={`absolute inset-y-0 right-0 ${side === 'ask' ? 'bg-down/15' : 'bg-up/15'}`}
          style={{ width: `${(total / max) * 100}%` }}
        />
        <span className={`relative text-left ${side === 'ask' ? 'text-down' : 'text-up'}`}>
          {formatPrice(price, precision)}
        </span>
        <span className="relative">{formatVolume(size)}</span>
        <span className="relative text-fg-muted">{formatVolume(total)}</span>
      </button>
    </li>
  );

  return (
    <section aria-label="Order book" className="flex min-h-0 flex-1 flex-col text-xs">
      <div className="grid grid-cols-3 px-3 py-1 text-right text-2xs text-fg-muted">
        <span className="text-left">Price</span>
        <span>Size</span>
        <span>Total</span>
      </div>
      <ul aria-label="Asks" className="flex flex-col-reverse">
        {asks.map((a, i) => row('ask', a, askCum[i]!))}
      </ul>
      <div
        className="flex justify-between border-y border-border px-3 py-1 font-mono text-2xs"
        data-testid="spread"
      >
        <span className="text-fg-muted">Spread</span>
        <span>
          {spread == null
            ? '—'
            : `${formatPrice(spread, precision)} (${((spread / bestAsk!) * 100).toFixed(3)}%)`}
        </span>
      </div>
      <ul aria-label="Bids">{bids.map((b, i) => row('bid', b, bidCum[i]!))}</ul>
      {canTrade && (
        <p className="mt-auto px-3 py-1 text-2xs text-fg-muted">
          Click a price to place a limit order there.
        </p>
      )}
    </section>
  );
}
