import { describe, expect, it } from 'vitest';
import type { PaperState } from '@repo/types';
import { markToMarket } from './paper-math';

const state = (positions: PaperState['positions'], balance = 10_000): PaperState => ({
  account: {
    id: 'a',
    currency: 'USDT',
    balance,
    initialBalance: 10_000,
    feeRate: 0.001,
    createdAt: '',
  },
  positions,
  openOrders: [],
  orderHistory: [],
  fills: [],
});

describe('markToMarket', () => {
  it('values longs and shorts at the live price', () => {
    const v = markToMarket(
      state([
        { ticker: 'A', qty: 2, avgPrice: 100, openedAt: '' },
        { ticker: 'B', qty: -1, avgPrice: 50, openedAt: '' },
      ]),
      { A: 110, B: 40 },
    );
    expect(v.positions.map((p) => p.unrealized)).toEqual([20, 10]);
    expect(v.positions[1]!.unrealizedPct).toBeCloseTo(20);
    expect(v.unrealized).toBe(30);
    expect(v.equity).toBe(10_030);
    expect(v.margin).toBe(250);
    expect(v.available).toBe(9_750);
    expect(v.returnPct).toBeCloseTo(0.3);
  });

  it('leaves positions without a live price unmarked', () => {
    const v = markToMarket(state([{ ticker: 'A', qty: 1, avgPrice: 100, openedAt: '' }]), {});
    expect(v.positions[0]!.unrealized).toBeNull();
    expect(v.equity).toBe(10_000);
  });
});
