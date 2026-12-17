import { describe, expect, it } from 'vitest';
import { filterOptions } from './search-options';

const options = [
  { value: 'a', label: 'BINANCE', detail: 'BTCUSDT', group: 'Spot' },
  { value: 'b', label: 'OKX', detail: 'BTCUSDT', group: 'Spot' },
  { value: 'c', label: 'BINANCE', detail: 'BTCUSDT.P', group: 'Perpetual' },
  { value: 'd', label: 'LBANK', detail: 'BTCUSDT.P', group: 'Perpetual' },
];
const found = (q: string) => filterOptions(options, q).map((o) => o.value);

describe('filterOptions', () => {
  it('returns everything for an empty query', () => {
    expect(found('  ')).toEqual(['a', 'b', 'c', 'd']);
  });
  it('matches every word against label, detail and group', () => {
    expect(found('okx')).toEqual(['b']);
    expect(found('perp bin')).toEqual(['c']);
    expect(found('nope')).toEqual([]);
  });
  it('puts label prefixes first without splitting groups', () => {
    expect(found('b')).toEqual(['a', 'b', 'c', 'd']);
    expect(found('l')).toEqual(['d', 'c']);
  });
});
