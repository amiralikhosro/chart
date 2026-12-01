import { describe, expect, it } from 'vitest';
import { baseOfTicker, coinIconSrc } from './coin-icon';

describe('baseOfTicker', () => {
  it('parses spot, perp and odd quotes', () => {
    expect(baseOfTicker('BINANCE:BTCUSDT')).toBe('BTC');
    expect(baseOfTicker('LBANK:GOLDUSDT.P')).toBe('GOLD');
    expect(baseOfTicker('BYBIT:ETHBTC')).toBe('ETH');
    expect(baseOfTicker('BINANCE:SOLFDUSD')).toBe('SOL');
    expect(baseOfTicker('OKX:BTC-USDT')).toBe('BTC');
    expect(baseOfTicker('BINANCE:1000PEPEUSDT.P')).toBe('1000PEPE');
  });
});

describe('coinIconSrc', () => {
  it('maps known bases and falls back to null', () => {
    expect(coinIconSrc('BTC')).toBe('/coins/btc.svg');
    expect(coinIconSrc('GOLD')).toBe('/coins/gold.svg');
    expect(coinIconSrc('NOSUCHCOIN')).toBeNull();
  });
});
