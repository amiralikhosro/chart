import { describe, expect, it } from 'vitest';
import { barCloseTime, intervalKind, utcOffsetLabel } from './time-zone';

describe('time zone helpers', () => {
  it('closes bars after their interval, months on the calendar', () => {
    expect(barCloseTime('1s')(1000)).toBe(1001);
    expect(barCloseTime('1h')(3600)).toBe(7200);
    const nov = Date.UTC(2026, 10, 1) / 1000;
    expect(barCloseTime('1M')(nov)).toBe(Date.UTC(2026, 11, 1) / 1000);
    const dec = Date.UTC(2026, 11, 1) / 1000;
    expect(barCloseTime('1M')(dec)).toBe(Date.UTC(2027, 0, 1) / 1000);
  });

  it('closes multi-month bars after their whole month group', () => {
    const q4 = Date.UTC(2026, 9, 1) / 1000;
    expect(barCloseTime('3M')(q4)).toBe(Date.UTC(2027, 0, 1) / 1000);
    const h2 = Date.UTC(2026, 6, 1) / 1000;
    expect(barCloseTime('6M')(h2)).toBe(Date.UTC(2027, 0, 1) / 1000);
    const y = Date.UTC(2026, 0, 1) / 1000;
    expect(barCloseTime('12M')(y)).toBe(Date.UTC(2027, 0, 1) / 1000);
    expect(barCloseTime('3h')(0)).toBe(10_800);
    expect(barCloseTime('3D')(0)).toBe(259_200);
  });

  it('classifies every interval into a drawing-visibility kind', () => {
    expect(intervalKind('45m')).toBe('minutes');
    expect(intervalKind('12h')).toBe('hours');
    expect(intervalKind('3D')).toBe('days');
    expect(intervalKind('1W')).toBe('weeks');
    expect(intervalKind('12M')).toBe('months');
  });

  it('labels offsets', () => {
    expect(utcOffsetLabel('UTC')).toBe('UTC');
    expect(utcOffsetLabel('Asia/Tokyo')).toBe('UTC+9');
  });
});
