import { describe, expect, it } from 'vitest';
import { autoPrecision, formatVolume } from './format';

describe('autoPrecision', () => {
  it('keeps 4 significant digits for small prices', () => {
    expect(autoPrecision(60_123.4)).toBe(2);
    expect(autoPrecision(1.5)).toBe(2);
    expect(autoPrecision(0.1234)).toBe(4);
    expect(autoPrecision(0.0578)).toBe(5);
    expect(autoPrecision(0.000_012_34)).toBe(8); // PEPE-like
    expect(autoPrecision(1e-12)).toBe(15); // LBank lists such coins: 10 would show 0.00
    expect(autoPrecision(0)).toBe(2);
  });
});

describe('formatVolume', () => {
  it('never shows a small size as zero', () => {
    expect(formatVolume(0.00095)).toBe('0.00095');
    expect(formatVolume(0.5)).toBe('0.5');
    expect(formatVolume(0)).toBe('0');
    expect(formatVolume(1_234_567)).toBe('1.23M');
  });
});
