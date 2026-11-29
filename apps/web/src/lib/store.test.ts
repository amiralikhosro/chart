import { describe, expect, it } from 'vitest';
import { migrateWorkspace } from './store';

describe('workspace persistence migration', () => {
  it('turns v0 indicator ids into instances, keeping everything else', () => {
    const v0 = {
      ticker: 'BINANCE:ETHUSDT',
      watchlist: ['A:B'],
      studies: ['volume', 'rsi14', 'bb', 'bogus'],
    };
    expect(migrateWorkspace(v0, 0)).toEqual({
      ticker: 'BINANCE:ETHUSDT',
      watchlist: ['A:B'],
      studies: [
        { uid: 'volume', type: 'volume', params: {} },
        { uid: 'rsi14', type: 'rsi', params: { period: 14 } },
        { uid: 'bb', type: 'bb', params: { period: 20, mult: 2 } },
      ],
    });
  });

  it('leaves current-version state alone', () => {
    const v1 = { studies: [{ uid: 'x', type: 'sma', params: { period: 9 } }] };
    expect(migrateWorkspace(structuredClone(v1), 1)).toEqual(v1);
  });
});
