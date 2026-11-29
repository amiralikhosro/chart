'use client';

import { useState } from 'react';
import { useScriptResults } from '@/lib/script-results';
import { scriptLabel } from '@/lib/scripts';
import { useWorkspace } from '@/lib/store';
import { EquityCurve } from './equity-curve';

const money = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
const pct = (v: number | null) => (v === null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`);

/** Results of the strategies on the active chart: metrics, equity, trades. */
export function StrategyTester() {
  const studies = useWorkspace((s) => s.studies);
  const results = useScriptResults((s) => s.byUid);
  const strategies = studies.filter((x) => x.type === 'script' && results[x.uid]?.backtest);
  const [picked, setPicked] = useState<string | null>(null);
  const current = strategies.find((x) => x.uid === picked) ?? strategies[0];

  if (!current) {
    return (
      <p className="p-4 text-sm text-fg-muted">
        Add a strategy to the active chart to test it — e.g. <em>MA Cross strategy</em> from Script
        → Open…
      </p>
    );
  }
  const res = results[current.uid]!;
  const bt = res.backtest!;
  const m = bt.metrics;
  const initial = res.meta?.strategy?.initialCapital ?? 10_000;
  const tiles: { label: string; value: string; tone?: 'up' | 'down' }[] = [
    {
      label: 'Net profit',
      value: `${money(m.netProfit)} (${pct(m.netProfitPercent)})`,
      tone: m.netProfit >= 0 ? 'up' : 'down',
    },
    { label: 'Closed trades', value: String(m.closedTrades) },
    { label: 'Win rate', value: m.winRate === null ? '—' : `${m.winRate.toFixed(1)}%` },
    {
      label: 'Profit factor',
      value: m.profitFactor === null ? (m.closedTrades ? '∞' : '—') : m.profitFactor.toFixed(2),
    },
    {
      label: 'Max drawdown',
      value: `${money(m.maxDrawdown)} (${m.maxDrawdownPercent.toFixed(2)}%)`,
      tone: 'down',
    },
    { label: 'Avg trade', value: m.avgTrade === null ? '—' : money(m.avgTrade) },
    { label: 'Buy & hold', value: pct(m.buyAndHoldPercent) },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3" aria-label="Strategy tester">
      <div className="mb-2 flex items-center gap-2">
        {strategies.length > 1 ? (
          <select
            aria-label="Strategy"
            value={current.uid}
            onChange={(e) => setPicked(e.target.value)}
            className="h-7 rounded-md border border-border bg-bg px-1 text-sm"
          >
            {strategies.map((x) => (
              <option key={x.uid} value={x.uid}>
                {results[x.uid]?.meta ? scriptLabel(results[x.uid]!.meta!, x.params) : 'Strategy'}
              </option>
            ))}
          </select>
        ) : (
          <h3 className="text-sm font-semibold">
            {res.meta ? scriptLabel(res.meta, current.params) : 'Strategy'}
          </h3>
        )}
        <span className="text-xs text-fg-muted">
          Equity · fills at the next bar&apos;s open · initial {money(initial)}
        </span>
      </div>
      <dl
        className="mb-3 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2"
        data-testid="strategy-metrics"
      >
        {tiles.map((t) => (
          <div key={t.label} className="rounded-md border border-border px-2.5 py-1.5">
            <dt className="text-[11px] uppercase tracking-wide text-fg-muted">{t.label}</dt>
            <dd
              className={`font-mono text-sm ${t.tone === 'up' ? 'text-up' : t.tone === 'down' ? 'text-down' : 'text-fg'}`}
            >
              {t.value}
            </dd>
          </div>
        ))}
      </dl>
      {res.times && <EquityCurve equity={bt.equity} times={res.times} initial={initial} />}
      <table className="mt-3 w-full text-left text-xs" aria-label="Trades">
        <thead className="text-fg-muted">
          <tr>
            <th className="py-1 font-medium">#</th>
            <th className="font-medium">Side</th>
            <th className="font-medium">Entry</th>
            <th className="font-medium">Exit</th>
            <th className="text-right font-medium">Qty</th>
            <th className="text-right font-medium">P&amp;L</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          {bt.trades
            .map((t, i) => ({ t, i }))
            .reverse()
            .map(({ t, i }) => (
              <tr key={i} className="border-t border-border/60">
                <td className="py-1 text-fg-muted">{i + 1}</td>
                <td className={t.direction === 'long' ? 'text-up' : 'text-down'}>{t.direction}</td>
                <td>
                  {new Date(t.entryTime * 1000).toLocaleString(undefined, {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}{' '}
                  @ {money(t.entryPrice)}
                </td>
                <td>
                  {t.exitTime === null
                    ? 'open'
                    : `${new Date(t.exitTime * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })} @ ${money(t.exitPrice!)}`}
                </td>
                <td className="text-right">{t.qty.toFixed(4)}</td>
                <td className={`text-right ${t.pnl >= 0 ? 'text-up' : 'text-down'}`}>
                  {money(t.pnl)} ({pct(t.pnlPercent)})
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
