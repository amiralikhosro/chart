import { describe, expect, it } from 'vitest';
import { mergePriceAxisLabels, showsAxisPrices } from './axis-labels';
import { TOOL_BY_ID } from './tools';

describe('showsAxisPrices', () => {
  it('hides box-tool prices until selected; other tools stay on', () => {
    expect(showsAxisPrices(true, false)).toBe(false);
    expect(showsAxisPrices(true, true)).toBe(true);
    expect(showsAxisPrices(false, false)).toBe(true);
  });

  it('treats the rectangle as a box tool and the trend line as not', () => {
    expect(TOOL_BY_ID.get('rectangle')?.box).toBeTruthy();
    expect(TOOL_BY_ID.get('trend-line')?.box).toBeFalsy();
  });
});

describe('mergePriceAxisLabels', () => {
  it('keeps one label per price and prefers the selected drawing', () => {
    const out = mergePriceAxisLabels([
      { price: 100, y: 10, text: '100', color: '#aaa', selected: false },
      { price: 100, y: 10, text: '100', color: '#f00', selected: true },
      { price: 200, y: 20, text: '200', color: '#0f0', selected: false },
      { price: 200, y: 20, text: '200', color: '#00f', selected: false },
    ]);
    expect(out).toEqual([
      { price: 100, y: 10, text: '100', color: '#f00', selected: true },
      { price: 200, y: 20, text: '200', color: '#0f0', selected: false },
    ]);
  });
});
