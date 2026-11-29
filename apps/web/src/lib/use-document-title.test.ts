import { describe, expect, it } from 'vitest';
import { priceTitle } from './use-document-title';

describe('priceTitle', () => {
  it('shows symbol, price and direction of the day change', () => {
    expect(priceTitle('BINANCE:BTCUSDT')).toBe('BTCUSDT · Charting Platform');
    expect(priceTitle('BINANCE:BTCUSDT', 60239.98, 1.46)).toMatch(
      /^BTCUSDT 60,239\.98 ▲ \+1\.46% · /,
    );
    expect(priceTitle('BINANCE:ETHUSDT', 1665.3, -0.5)).toMatch(
      /^ETHUSDT 1,665\.3\d? ▼ -0\.50% · /,
    );
  });
});
