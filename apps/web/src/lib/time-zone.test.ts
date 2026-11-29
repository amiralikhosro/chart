import { describe, expect, it } from 'vitest';
import { barCloseTime, utcOffsetLabel } from './time-zone';

describe('time zone helpers', () => {
  it('closes bars after their interval, months on the calendar', () => {
    expect(barCloseTime('1h')(3600)).toBe(7200);
    const nov = Date.UTC(2026, 10, 1) / 1000;
    expect(barCloseTime('1M')(nov)).toBe(Date.UTC(2026, 11, 1) / 1000);
    const dec = Date.UTC(2026, 11, 1) / 1000;
    expect(barCloseTime('1M')(dec)).toBe(Date.UTC(2027, 0, 1) / 1000);
  });

  it('labels offsets', () => {
    expect(utcOffsetLabel('UTC')).toBe('UTC');
    expect(utcOffsetLabel('Asia/Tokyo')).toBe('UTC+9');
  });
});
