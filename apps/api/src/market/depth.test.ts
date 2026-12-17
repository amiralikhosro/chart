import { describe, expect, it, vi } from 'vitest';
import { createDepthSource, depthRequest } from './depth';

const sym = (exchange: string) => ({
  ticker: `${exchange}:BTCUSDT`,
  exchange,
  base: 'BTC',
  quote: 'USDT',
});

describe('depth', () => {
  it('maps each venue to its endpoint and book shape', () => {
    expect(depthRequest(sym('LBANK'))!.url).toContain('symbol=btc_usdt');
    expect(depthRequest(sym('OKX'))!.url).toContain('instId=BTC-USDT');
    expect(depthRequest(sym('NOPE'))).toBeNull();
    expect(
      depthRequest({ ...sym('COINBASE'), ticker: 'COINBASE:BTCUSD', quote: 'USD' })!.url,
    ).toContain('BTC-USD');
    expect(
      depthRequest({ ...sym('KRAKEN'), ticker: 'KRAKEN:BTCUSD', quote: 'USD' })!.url,
    ).toContain('pair=XBTUSD');
    const [bids, asks] = depthRequest(sym('BYBIT'))!.read({
      result: {
        b: [
          ['100', '2'],
          ['99', '0'],
        ],
        a: [['101', '1.5']],
      },
    });
    expect(bids).toEqual([[100, 2]]); // empty levels dropped
    expect(asks).toEqual([[101, 1.5]]);
  });

  it('uses the derivatives book for perpetuals', () => {
    const perp = (exchange: string) => ({
      ...sym(exchange),
      ticker: `${exchange}:BTCUSDT.P`,
      perp: true,
    });
    expect(depthRequest(perp('BINANCE'))!.url).toContain('fapi.binance.com/fapi/v1/depth');
    expect(depthRequest(perp('BYBIT'))!.url).toContain('category=linear');
    expect(depthRequest(perp('OKX'))!.url).toContain('instId=BTC-USDT-SWAP');
    expect(depthRequest(perp('LBANK'))).toBeNull();
  });

  it('shares one venue request per symbol per second', async () => {
    const fetchJson = vi.fn(async () => ({ bids: [['1', '1']], asks: [['2', '1']] }));
    const depth = createDepthSource(fetchJson);
    const [a, b] = await Promise.all([depth(sym('BINANCE')), depth(sym('BINANCE'))]);
    expect(fetchJson).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a!.bids).toEqual([[1, 1]]);
  });
});
