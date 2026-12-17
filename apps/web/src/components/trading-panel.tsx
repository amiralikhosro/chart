'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchQuotes } from '@/lib/api';
import type { OrderSide, OrderType, PaperOrder, PaperState } from '@repo/types';
import { autoPrecision, formatPct, formatPrice, symbolOf } from '@/lib/format';
import type { AccountView } from '@/lib/paper-math';
import { money, useAccountView, usePaper, usePaperActions } from '@/lib/use-paper';
import { useSymbol } from '@/lib/use-symbol';
import { useWorkspace } from '@/lib/store';
import { authClient } from '@/lib/auth-client';
import { useTicketPrefill } from '@/lib/ticket';

const tone = (v: number | null | undefined) =>
  v == null || Math.abs(v) < 0.005 ? 'text-fg-muted' : v > 0 ? 'text-up' : 'text-down';
const signed = (v: number) => `${v > 0 ? '+' : ''}${money(v)}`;

/** Bottom-panel tab: paper account, order ticket for the active chart, positions/orders/history. */
export function TradingPanel() {
  const { data: session, isPending } = authClient.useSession();
  const paper = usePaper();
  const ticker = useWorkspace((s) => s.ticker);
  const extra = useMemo(() => [ticker], [ticker]);
  const { view, prices } = useAccountView(paper.data, extra);
  // REST snapshot until the first live tick arrives.
  const quote = useQuery({
    queryKey: ['quotes', [ticker]],
    queryFn: ({ signal }) => fetchQuotes([ticker], signal),
    enabled: !!session,
  });
  const last = prices[ticker] ?? quote.data?.find((q) => q.ticker === ticker)?.price ?? null;

  if (isPending) return null;
  if (!session)
    return (
      <p className="p-4 text-sm text-fg-muted">
        Sign in to paper trade: a simulated account with live prices, brackets and P&L.
      </p>
    );
  if (!paper.data || !view)
    return (
      <p className="p-4 text-sm text-fg-muted">
        {paper.isError ? 'Account unavailable.' : 'Loading account…'}
      </p>
    );

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[17rem_1fr]">
      <OrderTicket ticker={ticker} last={last} available={view.available} />
      <div className="flex min-h-0 min-w-0 flex-col">
        <AccountBar view={view} />
        <Tables state={paper.data} view={view} />
      </div>
    </div>
  );
}

function AccountBar({ view }: { view: AccountView }) {
  const { reset } = usePaperActions();
  const [confirm, setConfirm] = useState(false);
  const stat = (label: string, value: string, cls = '') => (
    <div className="flex flex-col">
      <span className="text-2xs text-fg-muted">{label}</span>
      <span className={`text-sm font-medium tabular-nums ${cls}`}>{value}</span>
    </div>
  );
  return (
    <div
      className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-border px-3 py-1.5"
      data-testid="paper-account"
    >
      {stat('Equity', money(view.equity))}
      {stat('Balance', money(view.balance))}
      {stat('Unrealized P&L', signed(view.unrealized), tone(view.unrealized))}
      {stat('Margin used', money(view.margin))}
      {stat('Available', money(view.available))}
      {stat('Return', formatPct(view.returnPct), tone(view.returnPct))}
      <button
        type="button"
        onClick={() => {
          if (!confirm) return setConfirm(true);
          setConfirm(false);
          reset.mutate(100_000);
        }}
        onBlur={() => setConfirm(false)}
        className={`ml-auto h-8 rounded-md px-2.5 text-xs ${confirm ? 'bg-down/15 text-down' : 'text-fg-muted hover:bg-surface-raised'}`}
      >
        {confirm ? 'Confirm reset to 100,000' : 'Reset account'}
      </button>
    </div>
  );
}

function OrderTicket({
  ticker,
  last,
  available,
}: {
  ticker: string;
  last: number | null;
  available: number;
}) {
  const { data: symbol } = useSymbol(ticker);
  const precision = symbol?.pricePrecision ?? autoPrecision(last ?? 1);
  const { place } = usePaperActions();
  const [side, setSide] = useState<OrderSide>('buy');
  const [type, setType] = useState<OrderType>('market');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('');
  const [tpOn, setTpOn] = useState(false);
  const [slOn, setSlOn] = useState(false);
  const [tp, setTp] = useState('');
  const [sl, setSl] = useState('');

  // A price picked in the order book: a limit order there.
  const prefill = useTicketPrefill();
  // Suggested levels are filled in once, then the fields are the user's: a price tick must
  // not write into one that was just cleared to type another number.
  const priced = useRef('');
  const bracketed = useRef({ tp: '', sl: '' });
  useEffect(() => {
    if (prefill.price == null || prefill.seq === 0) return;
    setType('limit');
    priced.current = ticker;
    setPrice(prefill.price.toFixed(symbol?.pricePrecision ?? autoPrecision(prefill.price)));
  }, [prefill.seq]);

  // New symbol: start from its price.
  useEffect(() => {
    setPrice('');
    setTp('');
    setSl('');
  }, [ticker]);
  const fmt = (v: number) => v.toFixed(precision);
  const ref = type === 'market' ? last : Number(price) || last;
  const dir = side === 'buy' ? 1 : -1;
  // Default bracket levels (+2% / −1% from the entry), filled in once a price is known.
  useEffect(() => {
    if (!ref || (type !== 'market' && priced.current !== ticker)) return;
    const key = `${ticker}|${side}`;
    if (tpOn && bracketed.current.tp !== key) {
      bracketed.current.tp = key;
      setTp(fmt(ref * (1 + 0.02 * dir)));
    }
    if (slOn && bracketed.current.sl !== key) {
      bracketed.current.sl = key;
      setSl(fmt(ref * (1 - 0.01 * dir)));
    }
  }, [tpOn, slOn, ref, dir, ticker]);
  useEffect(() => {
    if (type === 'market' || !last || priced.current === ticker) return;
    priced.current = ticker;
    setPrice(fmt(last));
  }, [type, last, ticker]);
  const toggleBracket = (which: 'tp' | 'sl', on: boolean) => {
    bracketed.current[which] = '';
    if (which === 'tp') {
      setTpOn(on);
      if (!on) setTp('');
    } else {
      setSlOn(on);
      if (!on) setSl('');
    }
  };
  const q = Number(qty);
  const notional = ref && q > 0 ? q * ref : 0;
  const fee = notional * 0.001;
  const setFraction = (f: number) => {
    if (!ref) return;
    const raw = (available * f) / ref / 1.001;
    setQty(String(Math.floor(raw * 1e6) / 1e6));
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!(q > 0)) return;
    place.mutate(
      {
        ticker,
        side,
        type,
        qty: q,
        ...(type === 'limit' ? { limitPrice: Number(price) } : {}),
        ...(type === 'stop' ? { stopPrice: Number(price) } : {}),
        ...(tpOn && Number(tp) > 0 ? { takeProfit: Number(tp) } : {}),
        ...(slOn && Number(sl) > 0 ? { stopLoss: Number(sl) } : {}),
      },
      { onSuccess: () => setQty('') },
    );
  };

  const input =
    'h-8 w-full rounded-md border border-border bg-bg px-2 text-right text-sm tabular-nums outline-none focus:border-accent';
  return (
    <form
      onSubmit={submit}
      aria-label="Order ticket"
      className="flex flex-col gap-1.5 overflow-y-auto border-r border-border px-3 py-2 text-sm"
    >
      <div className="flex items-baseline justify-between">
        <span className="font-mono font-semibold">{symbolOf(ticker)}</span>
        <span className="tabular-nums text-fg-muted" data-testid="ticket-last">
          {last == null ? '—' : formatPrice(last, precision)}
        </span>
      </div>
      <div role="radiogroup" aria-label="Side" className="grid grid-cols-2 gap-1">
        {(['buy', 'sell'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={side === s}
            onClick={() => setSide(s)}
            className={`h-8 rounded-md font-medium ${
              side === s
                ? s === 'buy'
                  ? 'bg-up text-white'
                  : 'bg-down text-white'
                : 'border border-border text-fg-muted hover:text-fg'
            }`}
          >
            {s === 'buy' ? 'Buy' : 'Sell'}
          </button>
        ))}
      </div>
      <div role="tablist" aria-label="Order type" className="flex gap-1 text-xs">
        {(['market', 'limit', 'stop'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={type === t}
            onClick={() => setType(t)}
            className={`flex-1 rounded px-2 py-1.5 capitalize ${type === t ? 'bg-surface-raised text-fg' : 'text-fg-muted hover:text-fg'}`}
          >
            {t}
          </button>
        ))}
      </div>
      {type !== 'market' && (
        <label className="grid grid-cols-[4.5rem_1fr] items-center gap-2">
          <span className="text-fg-muted">{type === 'limit' ? 'Limit' : 'Stop'}</span>
          <input
            aria-label={`${type} price`}
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            className={input}
          />
        </label>
      )}
      <label className="grid grid-cols-[4.5rem_1fr] items-center gap-2">
        <span className="text-fg-muted">Quantity</span>
        <input
          aria-label="Quantity"
          inputMode="decimal"
          placeholder="0"
          value={qty}
          onChange={(e) => setQty(e.target.value)}
          className={input}
        />
      </label>
      <div className="grid grid-cols-4 gap-1 text-2xs">
        {[0.1, 0.25, 0.5, 1].map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFraction(f)}
            className="rounded border border-border py-0.5 text-fg-muted hover:text-fg"
          >
            {f * 100}%
          </button>
        ))}
      </div>
      {(
        [
          ['tp', 'Take profit', tpOn, tp, setTp],
          ['sl', 'Stop loss', slOn, sl, setSl],
        ] as const
      ).map(([k, label, on, value, set]) => (
        <div key={k} className="grid grid-cols-[4.5rem_1fr] items-center gap-2">
          <label className="flex items-center gap-1.5 text-fg-muted">
            <input
              type="checkbox"
              checked={on}
              onChange={(e) => toggleBracket(k, e.target.checked)}
            />
            {k === 'tp' ? 'TP' : 'SL'}
          </label>
          <input
            aria-label={label}
            disabled={!on}
            inputMode="decimal"
            value={value}
            onChange={(e) => set(e.target.value)}
            className={`${input} disabled:opacity-40`}
          />
        </div>
      ))}
      <dl className="grid grid-cols-2 gap-y-0.5 text-xs text-fg-muted">
        <dt>Value</dt>
        <dd className="text-right tabular-nums">{money(notional)}</dd>
        <dt>Fee (0.1%)</dt>
        <dd className="text-right tabular-nums">{money(fee)}</dd>
        <dt>Available</dt>
        <dd className="text-right tabular-nums">{money(available)}</dd>
      </dl>
      <button
        type="submit"
        disabled={!(q > 0) || place.isPending || (type !== 'market' && !(Number(price) > 0))}
        className={`h-8 shrink-0 rounded-md font-medium text-white disabled:opacity-40 ${side === 'buy' ? 'bg-up hover:bg-up/90' : 'bg-down hover:bg-down/90'}`}
      >
        {side === 'buy' ? 'Buy' : 'Sell'} {q > 0 ? q : ''}{' '}
        {symbol ? symbolOf(ticker).replace(/USDT$/, '') : ''}{' '}
        {type !== 'market' ? `@ ${price}` : 'at market'}
      </button>
    </form>
  );
}

type Tab = 'positions' | 'orders' | 'history';

function orderPrice(o: PaperOrder) {
  return o.limitPrice ?? o.stopPrice;
}

function Tables({ state, view }: { state: PaperState; view: AccountView }) {
  const [tab, setTab] = useState<Tab>('positions');
  const { cancel, close } = usePaperActions();
  const setTicker = useWorkspace((s) => s.setTicker);
  const th = 'px-3 py-1.5 text-left font-medium';
  const td = 'px-3 py-1';
  const sym = (t: string) => (
    <button
      type="button"
      onClick={() => setTicker(t)}
      className="font-mono font-medium hover:text-accent"
    >
      {symbolOf(t)}
    </button>
  );
  const time = (iso: string) =>
    new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' });
  const counts: Record<Tab, number> = {
    positions: state.positions.length,
    orders: state.openOrders.length,
    history: state.fills.length,
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" aria-label="Account" className="flex gap-1 px-2 pt-1 text-xs">
        {(['positions', 'orders', 'history'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded px-2 py-1.5 capitalize ${tab === t ? 'bg-surface-raised text-fg' : 'text-fg-muted hover:text-fg'}`}
          >
            {t} {t !== 'history' && <span className="text-fg-muted">{counts[t]}</span>}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-xs tabular-nums">
          {tab === 'positions' && (
            <>
              <thead className="text-fg-muted">
                <tr>
                  <th className={th}>Symbol</th>
                  <th className={th}>Side</th>
                  <th className={`${th} text-right`}>Qty</th>
                  <th className={`${th} text-right`}>Entry</th>
                  <th className={`${th} text-right`}>Last</th>
                  <th className={`${th} text-right`}>Unrealized P&L</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {view.positions.map((p) => (
                  <tr key={p.ticker} className="border-t border-border">
                    <td className={td}>{sym(p.ticker)}</td>
                    <td className={`${td} ${p.qty > 0 ? 'text-up' : 'text-down'}`}>
                      {p.qty > 0 ? 'Long' : 'Short'}
                    </td>
                    <td className={`${td} text-right`}>{Math.abs(p.qty)}</td>
                    <td className={`${td} text-right`}>{money(p.avgPrice)}</td>
                    <td className={`${td} text-right`}>{p.last == null ? '—' : money(p.last)}</td>
                    <td className={`${td} text-right ${tone(p.unrealized)}`}>
                      {p.unrealized == null
                        ? '—'
                        : `${signed(p.unrealized)} (${formatPct(p.unrealizedPct!)})`}
                    </td>
                    <td className={`${td} text-right`}>
                      <button
                        type="button"
                        onClick={() => close.mutate(p.ticker)}
                        className="rounded px-2 py-1 hover:bg-surface-raised"
                        aria-label={`Close ${symbolOf(p.ticker)} position`}
                      >
                        Close
                      </button>
                    </td>
                  </tr>
                ))}
                {view.positions.length === 0 && <Empty cols={7}>No open positions.</Empty>}
              </tbody>
            </>
          )}
          {tab === 'orders' && (
            <>
              <thead className="text-fg-muted">
                <tr>
                  <th className={th}>Symbol</th>
                  <th className={th}>Side</th>
                  <th className={th}>Type</th>
                  <th className={`${th} text-right`}>Qty</th>
                  <th className={`${th} text-right`}>Price</th>
                  <th className={`${th} text-right`}>TP / SL</th>
                  <th className={th}>Placed</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {state.openOrders.map((o) => (
                  <tr key={o.id} className="border-t border-border">
                    <td className={td}>{sym(o.ticker)}</td>
                    <td className={`${td} ${o.side === 'buy' ? 'text-up' : 'text-down'}`}>
                      {o.side === 'buy' ? 'Buy' : 'Sell'}
                    </td>
                    <td className={`${td} capitalize`}>
                      {o.parentId ? (o.type === 'limit' ? 'Take profit' : 'Stop loss') : o.type}
                    </td>
                    <td className={`${td} text-right`}>{o.qty}</td>
                    <td className={`${td} text-right`}>
                      {orderPrice(o) == null ? 'Market' : money(orderPrice(o)!)}
                    </td>
                    <td className={`${td} text-right text-fg-muted`}>
                      {o.takeProfit || o.stopLoss
                        ? `${o.takeProfit ?? '—'} / ${o.stopLoss ?? '—'}`
                        : ''}
                    </td>
                    <td className={`${td} text-fg-muted`}>{time(o.createdAt)}</td>
                    <td className={`${td} text-right`}>
                      <button
                        type="button"
                        onClick={() => cancel.mutate(o.id)}
                        className="rounded px-2 py-1 hover:bg-surface-raised"
                        aria-label={`Cancel ${o.side} ${o.type} ${symbolOf(o.ticker)}`}
                      >
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))}
                {state.openOrders.length === 0 && <Empty cols={8}>No working orders.</Empty>}
              </tbody>
            </>
          )}
          {tab === 'history' && (
            <>
              <thead className="text-fg-muted">
                <tr>
                  <th className={th}>Time</th>
                  <th className={th}>Symbol</th>
                  <th className={th}>Side</th>
                  <th className={`${th} text-right`}>Qty</th>
                  <th className={`${th} text-right`}>Price</th>
                  <th className={`${th} text-right`}>Fee</th>
                  <th className={`${th} text-right`}>Realized P&L</th>
                </tr>
              </thead>
              <tbody>
                {state.fills.map((f) => (
                  <tr key={f.id} className="border-t border-border">
                    <td className={`${td} text-fg-muted`}>{time(f.createdAt)}</td>
                    <td className={td}>{sym(f.ticker)}</td>
                    <td className={`${td} ${f.side === 'buy' ? 'text-up' : 'text-down'}`}>
                      {f.side === 'buy' ? 'Buy' : 'Sell'}
                    </td>
                    <td className={`${td} text-right`}>{f.qty}</td>
                    <td className={`${td} text-right`}>{money(f.price)}</td>
                    <td className={`${td} text-right text-fg-muted`}>{money(f.fee)}</td>
                    <td className={`${td} text-right ${tone(f.realizedPnl)}`}>
                      {f.realizedPnl ? signed(f.realizedPnl) : '—'}
                    </td>
                  </tr>
                ))}
                {state.orderHistory
                  .filter((o) => o.status === 'rejected')
                  .slice(0, 5)
                  .map((o) => (
                    <tr key={o.id} className="border-t border-border text-fg-muted">
                      <td className={td}>{time(o.updatedAt)}</td>
                      <td className={td}>{symbolOf(o.ticker)}</td>
                      <td className={td} colSpan={5}>
                        Rejected {o.side} {o.type} {o.qty}: {o.reason}
                      </td>
                    </tr>
                  ))}
                {state.fills.length === 0 && <Empty cols={7}>No trades yet.</Empty>}
              </tbody>
            </>
          )}
        </table>
      </div>
    </div>
  );
}

function Empty({ cols, children }: { cols: number; children: React.ReactNode }) {
  return (
    <tr>
      <td colSpan={cols} className="px-3 py-6 text-center text-fg-muted">
        {children}
      </td>
    </tr>
  );
}
