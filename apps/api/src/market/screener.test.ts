import { describe, expect, it } from 'vitest';
import { ScreenerQuery, ScreenerSort } from '@repo/types';
import { screenerSql } from './screener';

const q = (input: Record<string, unknown> = {}) => ScreenerQuery.parse(input);

describe('screenerSql', () => {
  it('only lists tracked symbols and parameterizes every filter', () => {
    const { text, params } = screenerSql(
      q({ q: "x'; drop", minPrice: 1, maxChange: 5, minVolume: 1000, limit: 10, offset: 20 }),
    );
    expect(text).toContain('s.tier IS NOT NULL');
    expect(text).not.toContain('drop');
    expect(params).toEqual(["%x'; drop%", 1, 5, 1000, 10, 20]);
    expect(text).toMatch(/LIMIT \$5 OFFSET \$6/);
  });

  it('filters by exchange as a parameter', () => {
    const { text, params } = screenerSql(q({ exchange: 'LBANK' }));
    expect(text).toContain('s.exchange = $1');
    expect(params[0]).toBe('LBANK');
  });

  it('filters relative volume on the computed column, before paging', () => {
    const { text, params } = screenerSql(q({ minRelVolume: 2, limit: 5 }));
    expect(text).toMatch(/FROM rows\s+WHERE rel_volume >= \$1/);
    expect(params).toEqual([2, 5, 0]);
  });

  it('filters spot vs perpetual with literal SQL', () => {
    const perp = screenerSql(q({ market: 'perp' }));
    expect(perp.text).toContain("AND s.asset_class = 'futures'");
    expect(perp.params).toEqual([100, 0]);
    expect(screenerSql(q({ market: 'spot' })).text).toContain("s.asset_class = 'crypto'");
    expect(screenerSql(q({ market: 'stock' })).text).toContain("s.asset_class IN ('stock', 'etf')");
    expect(screenerSql(q({ market: 'forex' })).text).toContain("s.asset_class = 'forex'");
    expect(screenerSql(q({ market: 'commodity' })).text).toContain("s.asset_class = 'commodity'");
    expect(screenerSql(q()).text).not.toContain('AND s.asset_class');
  });

  it('escapes LIKE wildcards in the search', () => {
    expect(screenerSql(q({ q: '50%_' })).params[0]).toBe('%50\\%\\_%');
  });

  it('maps every sort key to a column and puts nulls last', () => {
    for (const sort of ScreenerSort.options) {
      const { text } = screenerSql(q({ sort, dir: 'asc' }));
      expect(text).toMatch(/ORDER BY \w+ ASC NULLS LAST, ticker/);
    }
    expect(screenerSql(q()).text).toContain('ORDER BY quote_volume DESC');
  });

  it('measures change vs the close of a bar that had closed a period ago', () => {
    expect(screenerSql(q()).text).toContain("ts <= now() - INTERVAL '7 days' - INTERVAL '1 day'");
  });
});
