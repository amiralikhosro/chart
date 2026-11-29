import { usedMargin, type PaperPosition, type PaperState } from '@repo/types';

export interface PositionView extends PaperPosition {
  last: number | null;
  unrealized: number | null;
  unrealizedPct: number | null;
}

export interface AccountView {
  balance: number;
  equity: number;
  unrealized: number;
  margin: number;
  available: number;
  /** Total return vs the initial balance, percent. */
  returnPct: number;
  positions: PositionView[];
}

/** Marks positions to the live price (or the entry price until one arrives). */
export function markToMarket(state: PaperState, prices: Record<string, number>): AccountView {
  const positions = state.positions.map((p) => {
    const last = prices[p.ticker] ?? null;
    const unrealized = last == null ? null : (last - p.avgPrice) * p.qty;
    return {
      ...p,
      last,
      unrealized,
      unrealizedPct:
        unrealized == null ? null : (unrealized / (Math.abs(p.qty) * p.avgPrice)) * 100,
    };
  });
  const unrealized = positions.reduce((s, p) => s + (p.unrealized ?? 0), 0);
  const margin = usedMargin(state.positions);
  const { balance, initialBalance } = state.account;
  const equity = balance + unrealized;
  return {
    balance,
    equity,
    unrealized,
    margin,
    available: Math.max(0, balance - margin),
    returnPct: ((equity - initialBalance) / initialBalance) * 100,
    positions,
  };
}
