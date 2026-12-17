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
    screener: vi.fn(async () => ({ rows: [], total: 0 })),
    overview: vi.fn(async () => null),
    exchanges: vi.fn(async () => [{ id: 'LBANK', symbols: 100 }]),
    depth: vi.fn(async (ticker: string) => ({
      ticker,
      bids: [[1, 2]] as [number, number][],
      asks: [[3, 4]] as [number, number][],
      time: 1,
    })),
    ...overrides,
  };
}

const app = (market: MarketRepo) =>
  buildApp({ webOrigin: 'http://localhost:3000', probes: { db: ok, redis: ok }, market });

describe('market routes', () => {
  it('compresses large responses for clients that accept it', async () => {
    const bars = Array.from({ length: 500 }, (_, i) => ({
      time: 1_700_000_000 + i * 3600,
      open: 100 + i,
      high: 101 + i,
      low: 99 + i,
      close: 100.5 + i,
      volume: 12.5,
    }));
    const market = repo({
      bars: vi.fn(async (q) => ({
        ticker: q.ticker,
        interval: q.interval,
        bars,
        noMoreData: false,
      })),
    });
    const url = '/v1/bars?ticker=BINANCE:BTCUSDT&interval=1h';
    const a = await app(market);
    const br = await a.inject({ url, headers: { 'accept-encoding': 'br, gzip' } });
    expect(br.headers['content-encoding']).toBe('br');
    const plain = await a.inject({ url });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(br.rawPayload.length).toBeLessThan(plain.rawPayload.length / 3);
  });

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

  it('parses screener filters and rejects unknown sorts', async () => {
    const market = repo();
    const a = await app(market);
    const res = await a.inject(
      '/v1/screener?minChange=-5&minVolume=1e6&sort=change&dir=asc&limit=50',
    );
    expect(res.statusCode).toBe(200);
    expect(market.screener).toHaveBeenCalledWith(
      expect.objectContaining({
        minChange: -5,
        minVolume: 1e6,
        sort: 'change',
        dir: 'asc',
        limit: 50,
        offset: 0,
        q: '',
      }),
    );
    expect((await a.inject('/v1/screener?sort=marketcap')).statusCode).toBe(400);
    expect((await a.inject('/v1/screener?limit=5000')).statusCode).toBe(400);
  });

  it('lists exchanges and filters the screener by one', async () => {
    const market = repo();
    const a = await app(market);
    expect((await a.inject('/v1/exchanges')).json()).toEqual({
      exchanges: [{ id: 'LBANK', symbols: 100 }],
    });
    await a.inject('/v1/screener?exchange=LBANK');
    expect(market.screener).toHaveBeenCalledWith(expect.objectContaining({ exchange: 'LBANK' }));
    expect((await a.inject('/v1/screener?exchange=lb%20ank')).statusCode).toBe(400);
  });

  it('serves order books and maps upstream failures to 502', async () => {
    const a = await app(repo());
    const ok = await a.inject('/v1/depth?ticker=LBANK:BTCUSDT');
    expect(ok.json()).toMatchObject({ bids: [[1, 2]], asks: [[3, 4]] });
    expect((await a.inject('/v1/depth?ticker=bad')).statusCode).toBe(400);
    const down = await app(repo({ depth: async () => Promise.reject(new Error('x')) }));
    expect((await down.inject('/v1/depth?ticker=LBANK:BTCUSDT')).statusCode).toBe(502);
  });

  it('passes the exchange filter to symbol search and validates it', async () => {
    const r = repo();
    const a = await app(r);
    expect((await a.inject('/v1/symbols?q=btc&exchange=OKX')).statusCode).toBe(200);
    expect(r.searchSymbols).toHaveBeenCalledWith('btc', 20, 'OKX', undefined);
    expect((await a.inject('/v1/symbols?q=btc')).statusCode).toBe(200);
    expect(r.searchSymbols).toHaveBeenLastCalledWith('btc', 20, undefined, undefined);
    expect((await a.inject('/v1/symbols?q=aapl&market=stock')).statusCode).toBe(200);
    expect(r.searchSymbols).toHaveBeenLastCalledWith('aapl', 20, undefined, 'stock');
    expect((await a.inject('/v1/symbols?market=bonds')).statusCode).toBe(400);
    expect((await a.inject('/v1/symbols?exchange=okx;drop')).statusCode).toBe(400);
  });

  it('validates overview tickers and 404s unknown ones', async () => {
    const a = await app(repo());
    expect((await a.inject('/v1/symbols/BINANCE%3ABTCUSDT/overview')).statusCode).toBe(404);
    expect((await a.inject('/v1/symbols/not-a-ticker/overview')).statusCode).toBe(400);
  });
});
