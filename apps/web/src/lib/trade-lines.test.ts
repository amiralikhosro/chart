import { describe, expect, it } from 'vitest';
import type { PaperOrder, PaperState } from '@repo/types';
import { orderIdOfLine, tradeLines } from './trade-lines';

const order = (o: Partial<PaperOrder>): PaperOrder => ({
  id: 'o1',
  ticker: 'X:A',
  side: 'buy',
  type: 'limit',
  qty: 1,
  limitPrice: 90,
  stopPrice: null,
  takeProfit: null,
  stopLoss: null,
  reduceOnly: false,
  parentId: null,
  ocoGroup: null,
  status: 'open',
  filledQty: 0,
  filledPrice: null,
  reason: null,
  createdAt: '',
  updatedAt: '',
  ...o,
});

const state: PaperState = {
  account: { id: 'a', currency: 'USDT', balance: 1, initialBalance: 1, feeRate: 0, createdAt: '' },
  positions: [{ ticker: 'X:A', qty: -2, avgPrice: 100, openedAt: '' }],
  openOrders: [
    order({}),
    order({ id: 'tp', side: 'buy', parentId: 'p', limitPrice: 80 }),
    order({ id: 'sl', side: 'buy', type: 'stop', parentId: 'p', limitPrice: null, stopPrice: 110 }),
    order({ id: 'other', ticker: 'X:B' }),
    order({ id: 'mkt', type: 'market', limitPrice: null }),
  ],
  orderHistory: [],
  fills: [],
};

describe('tradeLines', () => {
  it('draws the position and draggable working orders of one symbol', () => {
    const lines = tradeLines(state, 'X:A', { up: 'g', down: 'r' });
    expect(lines.map((l) => [l.title, l.price, l.color, !!l.draggable])).toEqual([
      ['Short 2', 100, 'r', false],
      ['Buy limit 1', 90, 'g', true],
      ['TP 1', 80, 'g', true],
      ['SL 1', 110, 'g', true],
    ]);
    expect(orderIdOfLine(lines[3]!.id)).toBe('sl');
    expect(orderIdOfLine(lines[0]!.id)).toBeNull();
  });
});
