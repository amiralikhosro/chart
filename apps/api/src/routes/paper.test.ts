import { describe, expect, it, vi } from 'vitest';
import { PlaceOrder, type PaperOrder } from '@repo/types';
import { buildApp } from '../app';
import type { PaperRepo } from '../paper/repo';
import { bracketError } from '../paper/bracket';

const ok = async () => undefined;
const ORDER = { id: '00000000-0000-4000-8000-000000000001' } as PaperOrder;

function repo(overrides: Partial<PaperRepo> = {}): PaperRepo {
  return {
    state: vi.fn(async () => ({}) as never),
    place: vi.fn(async () => ({ order: ORDER })),
    modify: vi.fn(async () => ORDER),
    cancel: vi.fn(async () => true),
    closePosition: vi.fn(async () => null),
    reset: vi.fn(async () => ({}) as never),
    ...overrides,
  };
}

const app = (
  paper: PaperRepo,
  user: string | null = 'u1',
  price: number | null = 100,
  quote = 'USDT',
) =>
  buildApp({
    webOrigin: 'http://localhost:3000',
    probes: { db: ok, redis: ok },
    paper: {
      repo: paper,
      stream: { subscribe: () => () => undefined },
      getUserId: async () => user,
      lastPrice: async () => (price === null ? null : { price, quote }),
    },
  });

const post = (a: Awaited<ReturnType<typeof app>>, url: string, payload: object) =>
  a.inject({ method: 'POST', url, payload });

const order = (o: object) => ({
  ticker: 'BINANCE:BTCUSDT',
  side: 'buy',
  type: 'market',
  qty: 1,
  ...o,
});

describe('paper routes', () => {
  it('requires a session', async () => {
    const res = await (await app(repo(), null)).inject('/v1/paper');
    expect(res.statusCode).toBe(401);
  });

  it('places a valid order and passes the parsed body to the repo', async () => {
    const r = repo();
    const res = await post(
      await app(r),
      '/v1/paper/orders',
      order({ type: 'limit', limitPrice: 95 }),
    );
    expect(res.statusCode).toBe(201);
    expect(r.place).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ type: 'limit', limitPrice: 95, reduceOnly: false }),
    );
  });

  it('rejects incomplete orders, bad brackets and symbols without live data', async () => {
    const a = await app(repo());
    expect((await post(a, '/v1/paper/orders', order({ type: 'limit' }))).statusCode).toBe(400);
    expect((await post(a, '/v1/paper/orders', order({ qty: -1 }))).statusCode).toBe(400);
    const tp = await post(a, '/v1/paper/orders', order({ takeProfit: 90 }));
    expect(tp.statusCode).toBe(400);
    expect(tp.json().message).toMatch(/Take profit must be above/);
    const dead = await post(await app(repo(), 'u1', null), '/v1/paper/orders', order({}));
    expect(dead.json().message).toMatch(/No live market data/);
  });

  it('refuses to open positions whose profit is not in dollars, but lets them be reduced', async () => {
    const r = repo();
    const a = await app(r, 'u1', 160, 'JPY');
    const res = await post(a, '/v1/paper/orders', order({ ticker: 'FOREX:USDJPY' }));
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/not JPY/);
    expect(r.place).not.toHaveBeenCalled();
    const close = order({ ticker: 'FOREX:USDJPY', side: 'sell', reduceOnly: true });
    expect((await post(a, '/v1/paper/orders', close)).statusCode).toBe(201);
  });

  it('maps modify outcomes to status codes', async () => {
    const url = `/v1/paper/orders/${ORDER.id}`;
    const patch = (r: PaperRepo) =>
      app(r).then((a) => a.inject({ method: 'PATCH', url, payload: { limitPrice: 99 } }));
    expect((await patch(repo())).statusCode).toBe(200);
    expect((await patch(repo({ modify: async () => 'not_open' }))).statusCode).toBe(409);
    expect((await patch(repo({ modify: async () => 'invalid' }))).statusCode).toBe(400);
    expect((await patch(repo({ modify: async () => 'bracket' }))).statusCode).toBe(400);
    expect((await patch(repo({ modify: async () => 'not_found' }))).statusCode).toBe(404);
    const empty = await (await app(repo())).inject({ method: 'PATCH', url, payload: {} });
    expect(empty.statusCode).toBe(400);
  });

  it('cancels, closes positions and resets', async () => {
    const a = await app(repo());
    expect(
      (await a.inject({ method: 'DELETE', url: `/v1/paper/orders/${ORDER.id}` })).statusCode,
    ).toBe(204);
    expect((await a.inject({ method: 'DELETE', url: '/v1/paper/orders/nope' })).statusCode).toBe(
      404,
    );
    expect((await post(a, '/v1/paper/positions/BINANCE:BTCUSDT/close', {})).statusCode).toBe(404);
    expect((await post(a, '/v1/paper/reset', { balance: 10 })).statusCode).toBe(400);
    expect((await post(a, '/v1/paper/reset', { balance: 5000 })).statusCode).toBe(200);
  });
});

describe('bracketError', () => {
  const p = (o: object) => PlaceOrder.parse(order(o));
  it('checks take profit and stop loss against the entry', () => {
    expect(bracketError(p({ takeProfit: 110, stopLoss: 90 }), 100)).toBeNull();
    expect(bracketError(p({ side: 'sell', takeProfit: 90, stopLoss: 110 }), 100)).toBeNull();
    expect(bracketError(p({ side: 'sell', stopLoss: 95 }), 100)).toMatch(/above/);
    // Limit orders use their own price, not the last price.
    expect(bracketError(p({ type: 'limit', limitPrice: 80, takeProfit: 90 }), 100)).toBeNull();
  });

  it('uses the last price for orders the market has already reached', () => {
    // A buy limit at 120 fills at 100 now: a stop at 110 would close it at once.
    expect(bracketError(p({ type: 'limit', limitPrice: 120, stopLoss: 110 }), 100)).toMatch(
      /below/,
    );
    expect(bracketError(p({ type: 'limit', limitPrice: 120, stopLoss: 90 }), 100)).toBeNull();
    const sell = { side: 'sell', type: 'limit', limitPrice: 80 };
    expect(bracketError(p({ ...sell, stopLoss: 90 }), 100)).toMatch(/above/);
    // A buy stop below the market triggers at the market.
    expect(bracketError(p({ type: 'stop', stopPrice: 90, takeProfit: 95 }), 100)).toMatch(/above/);
    // No price known: the order's own.
    expect(bracketError(p({ type: 'limit', limitPrice: 120, stopLoss: 110 }), null)).toBeNull();
  });

  it('rejects inconsistent brackets at parse time', () => {
    expect(PlaceOrder.safeParse(order({ takeProfit: 90, stopLoss: 95 })).success).toBe(false);
    expect(PlaceOrder.safeParse(order({ reduceOnly: true, stopLoss: 90 })).success).toBe(false);
  });
});
