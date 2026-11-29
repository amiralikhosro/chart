import type { Bar } from '@repo/types';

/** Deterministic random-walk bars so the chart works before market data lands (Phase 1). */
export function demoBars(count: number, intervalSec: number, seed = 42): Bar[] {
  let s = seed;
  const rand = () => {
    s = (s * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return s / 2 ** 32;
  };
  const end = Math.floor(Date.UTC(2026, 10, 28) / 1000);
  const start = end - count * intervalSec;
  const bars: Bar[] = [];
  let close = 100;
  for (let i = 0; i < count; i++) {
    const open = close;
    close = Math.max(1, open * (1 + (rand() - 0.5) * 0.03));
    const high = Math.max(open, close) * (1 + rand() * 0.01);
    const low = Math.min(open, close) * (1 - rand() * 0.01);
    bars.push({
      time: start + i * intervalSec,
      open,
      high,
      low,
      close,
      volume: Math.round(rand() * 1e6),
    });
  }
  return bars;
}
