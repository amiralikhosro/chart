import { describe, expect, it } from 'vitest';
import { formatCountdown } from './countdown-layer';

describe('formatCountdown', () => {
  it('formats seconds, hours and days compactly', () => {
    expect(formatCountdown(42)).toBe('0:42');
    expect(formatCountdown(12 * 60 + 5)).toBe('12:05');
    expect(formatCountdown(3 * 3600 + 12 * 60 + 5)).toBe('3:12:05');
    expect(formatCountdown(4 * 86400 + 3 * 3600 + 12 * 60)).toBe('4d 03:12');
    expect(formatCountdown(-5)).toBe('0:00');
  });
});
