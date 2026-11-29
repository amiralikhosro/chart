import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app';
import type { MarketRepo } from '../market/repo';

const ok = async () => undefined;

function repo(overrides: Partial<MarketRepo> = {}): MarketRepo {
  return {
    searchSymbols: vi.fn(async () => []),
    bars: vi.fn(async (q) => ({
      ticker: q.ticker,
      interval: q.interval,
      bars: [],
      noMoreData: true,
    })),
    quotes: vi.fn(async () => []),
    ...overrides,
  };
}

const app = (market: MarketRepo) =>
  buildApp({ webOrigin: 'http://localhost:3000', probes: { db: ok, redis: ok }, market });

describe('market routes', () => {
  it('validates and defaults bar queries', async () => {
    const market = repo();
    const res = await (await app(market)).inject('/v1/bars?ticker=BINANCE:BTCUSDT&interval=1h');
    expect(res.statusCode).toBe(200);
    expect(market.bars).toHaveBeenCalledWith(
      { ticker: 'BINANCE:BTCUSDT', interval: '1h', limit: 1000 },
      expect.any(Number),
    );
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('caches history pages and rejects bad intervals', async () => {
    const a = await app(repo());
    const page = await a.inject('/v1/bars?ticker=X:Y&interval=1h&to=1700000000');
    expect(page.headers['cache-control']).toContain('max-age');
    expect((await a.inject('/v1/bars?ticker=X:Y&interval=7m')).statusCode).toBe(400);
  });

  it('404s unknown tickers', async () => {
    const res = await (
      await app(repo({ bars: async () => null }))
    ).inject('/v1/bars?ticker=X:Y&interval=1m');
    expect(res.statusCode).toBe(404);
  });

  it('dedupes quote tickers', async () => {
    const market = repo();
    await (await app(market)).inject('/v1/quotes?tickers=A:B,A:B,,C:D');
    expect(market.quotes).toHaveBeenCalledWith(['A:B', 'C:D']);
  });
});
