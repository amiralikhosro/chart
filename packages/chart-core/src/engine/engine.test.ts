import { describe, expect, it } from 'vitest';
import { percentFormatter, priceFormatter, volumeFormatter } from './format';
import { PriceScale, fromScaleSpace, niceStep, priceTicks, toScaleSpace } from './price-scale';
import { Series } from './series';
import { TimeScale, MAX_SPACING } from './time-scale';
import { TimeFormat, W_DAY, W_HOUR, W_MONTH, W_YEAR, pickTicks, tickWeight } from './time-format';
import { layoutTags } from './chart';

describe('Series', () => {
  it('keeps study values on their bars when bars come or go at the start', () => {
    const s = new Series('line');
    s.setValues([1, 2, 3]);
    s.shiftValues(2);
    expect(s.close).toEqual([NaN, NaN, 1, 2, 3]);
    s.shiftValues(-3);
    expect(s.close).toEqual([2, 3]);
  });
});

describe('TimeScale', () => {
  it('follows new bars, but not while scrolled back', () => {
    const t = new TimeScale();
    t.width = 800;
    t.count = 1000;
    const right = t.rightOffset;
    t.append();
    expect(t.rightOffset).toBe(right);
    t.rightOffset = -300;
    const before = t.visible();
    t.append();
    expect(t.visible()).toEqual(before);
  });

  const make = (count = 100, width = 800) => {
    const t = new TimeScale();
    t.count = count;
    t.width = width;
    return t;
  };

  it('maps fractional logical indices linearly and back', () => {
    const t = make();
    const x0 = t.toX(50);
    expect(t.toX(50.5) - x0).toBeCloseTo(t.spacing / 2);
    expect(t.toLogical(t.toX(37.25))).toBeCloseTo(37.25);
  });

  it('setVisible shows the requested bars edge to edge', () => {
    const t = make();
    t.setVisible({ from: 20, to: 59 });
    expect(t.spacing).toBeCloseTo(800 / 40);
    expect(t.toX(20)).toBeCloseTo(t.spacing / 2);
    expect(t.toX(59)).toBeCloseTo(800 - t.spacing / 2);
  });

  it('centres a short range when the spacing hits its maximum', () => {
    const t = make(3);
    t.setVisible({ from: 0, to: 2 });
    expect(t.spacing).toBe(MAX_SPACING);
    const mid = (t.toX(0) + t.toX(2)) / 2;
    expect(mid).toBeCloseTo(400);
  });

  it('zooms around the pointer: the bar under it stays put', () => {
    const t = make();
    const x = 300;
    const before = t.toLogical(x);
    t.zoomAt(x, 1.7);
    expect(t.toLogical(x)).toBeCloseTo(before);
  });

  it('dragging right moves the content right (back in time)', () => {
    const t = make();
    const from = t.visible().from;
    const x = t.toX(50);
    t.scrollPx(40);
    expect(t.toX(50)).toBeCloseTo(x + 40);
    expect(t.visible().from).toBeLessThan(from);
  });

  it('keeps some data on screen when scrolled far away', () => {
    const t = make();
    t.scrollPx(1e6); // far back in history
    expect(t.visible().to).toBeGreaterThan(0);
    t.scrollPx(-2e6); // far into the future
    expect(t.visible().from).toBeLessThan(99);
  });

  it('keeps the same bars on screen when history is prepended (offset is from the last bar)', () => {
    const t = make();
    t.setVisible({ from: 60, to: 99 });
    const firstX = t.toX(60);
    t.count = 150; // 50 bars prepended: bar 60 is now 110
    expect(t.toX(110)).toBeCloseTo(firstX);
  });
});

describe('PriceScale', () => {
  it('fits data inside the margins and inverts', () => {
    const s = new PriceScale({ top: 0.1, bottom: 0.1 });
    s.height = 100;
    s.fit(10, 20);
    expect(s.toY(20)).toBeCloseTo(10);
    expect(s.toY(10)).toBeCloseTo(90);
    s.invert = true;
    expect(s.toY(20)).toBeCloseTo(90);
    expect(s.fromY(90)).toBeCloseTo(20);
  });

  it('shows the real range of prices down to 1e-15', () => {
    const s = new PriceScale({ top: 0, bottom: 0 });
    s.height = 340;
    s.fit(1e-15, 9e-15);
    expect(s.toY(9e-15)).toBeCloseTo(0);
    expect(s.toY(1e-15)).toBeCloseTo(340);
    const ticks = priceTicks(s, 1);
    expect(ticks.length).toBeGreaterThan(4);
    expect(new Set(ticks.map((t) => t.price)).size).toBe(ticks.length);
    expect(priceFormatter(15).format(3e-15)).toBe('0.000000000000003');
  });

  it('reset drops a manual range, so another symbol is fitted to its own prices', () => {
    const s = new PriceScale({ top: 0, bottom: 0 });
    s.height = 100;
    s.fit(40_000, 50_000);
    s.zoom(2, 50);
    expect(s.autoScale).toBe(false);
    s.reset();
    expect(s.autoScale).toBe(true);
    expect(s.range).toBeNull();
  });

  it('pads a flat range so it still has height', () => {
    const s = new PriceScale({ top: 0, bottom: 0 });
    s.height = 100;
    s.fit(5, 5);
    expect(s.range!.max).toBeGreaterThan(s.range!.min);
  });

  it('zoom keeps the anchor price and turns autoscale off', () => {
    const s = new PriceScale({ top: 0, bottom: 0 });
    s.height = 200;
    s.fit(0, 100);
    const at = s.fromY(50);
    s.zoom(2, 50);
    expect(s.fromY(50)).toBeCloseTo(at);
    expect(s.autoScale).toBe(false);
  });

  it('transforms values per mode and back', () => {
    for (const mode of ['normal', 'log', 'percent', 'indexed'] as const) {
      const v = toScaleSpace(mode, 123.4, 100);
      expect(fromScaleSpace(mode, v, 100)).toBeCloseTo(123.4);
    }
    expect(toScaleSpace('percent', 110, 100)).toBeCloseTo(10);
    expect(toScaleSpace('indexed', 110, 100)).toBeCloseTo(110);
    expect(toScaleSpace('log', -1, 0)).toBeNaN();
  });

  it('niceStep picks 1/2/2.5/5 × 10^k', () => {
    expect(niceStep(0.7)).toBe(1);
    expect(niceStep(1.3)).toBe(2);
    expect(niceStep(2.2)).toBe(2.5);
    expect(niceStep(37)).toBe(50);
    expect(niceStep(0.0031)).toBeCloseTo(0.005);
  });

  it('linear ticks are round, evenly spaced and inside the pane', () => {
    const s = new PriceScale({ top: 0, bottom: 0 });
    s.height = 340;
    s.fit(101.3, 148.9);
    const ticks = priceTicks(s, NaN, 34);
    expect(ticks.length).toBeGreaterThan(3);
    const step = ticks[1]!.price - ticks[0]!.price;
    for (const t of ticks) {
      expect(Math.abs(t.price / step - Math.round(t.price / step))).toBeLessThan(1e-9);
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeLessThanOrEqual(340);
    }
  });

  it('respects the minimum step (no ticks finer than the price precision)', () => {
    const s = new PriceScale({ top: 0, bottom: 0 });
    s.height = 400;
    s.fit(1, 1.02);
    const ticks = priceTicks(s, NaN, 34, 0.01);
    expect(ticks.length).toBeLessThanOrEqual(3);
  });

  it('log ticks are round numbers across decades without crowding', () => {
    const s = new PriceScale({ top: 0, bottom: 0 });
    s.mode = 'log';
    s.height = 500;
    s.fit(Math.log10(9), Math.log10(2000));
    const ticks = priceTicks(s, NaN, 34);
    expect(ticks.length).toBeGreaterThan(4);
    for (const t of ticks) expect(String(t.price)).toMatch(/^[0-9]+(\.[0-9]+)?$/);
    const ys = ticks.map((t) => t.y).sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThan(20);
  });
});

describe('time ticks', () => {
  const fmt = new TimeFormat('UTC');
  const at = (iso: string) => Date.parse(iso) / 1000;

  it('weighs bigger calendar changes higher', () => {
    const p = (iso: string) => fmt.partsOf(at(iso));
    expect(tickWeight(p('2025-01-01T00:00Z'), p('2024-12-31T23:00Z'))).toBeGreaterThanOrEqual(
      W_YEAR,
    );
    expect(tickWeight(p('2025-02-01T00:00Z'), p('2025-01-31T23:00Z'))).toBe(W_MONTH);
    expect(tickWeight(p('2025-02-02T00:00Z'), p('2025-02-01T23:00Z'))).toBe(W_DAY);
    const noon = tickWeight(p('2025-02-02T12:00Z'), p('2025-02-02T11:00Z'));
    const one = tickWeight(p('2025-02-02T13:00Z'), p('2025-02-02T12:00Z'));
    expect(noon).toBeGreaterThan(one);
    expect(one).toBe(W_HOUR);
  });

  it('labels ticks by their weight', () => {
    expect(fmt.tickLabel(at('2025-01-01T00:00Z'), W_YEAR)).toBe('2025');
    expect(fmt.tickLabel(at('2025-03-07T00:00Z'), W_DAY)).toBe('7');
    expect(fmt.tickLabel(at('2025-03-07T14:30Z'), W_HOUR)).toBe('14:30');
  });

  it('respects the time zone (DST-exact via Intl)', () => {
    const ny = new TimeFormat('America/New_York');
    expect(ny.partsOf(at('2025-07-01T16:00Z')).hour).toBe(12);
    expect(ny.partsOf(at('2025-01-01T17:00Z')).hour).toBe(12);
  });

  it('keeps the same labels on the same bars while the chart is panned', () => {
    // Bars of one interval at many zooms: labels of a window must be those of any other window
    // that shows the same bars (picked with a margin, as the chart does).
    const series: [string, number, number][] = [
      ['daily', 86_400, 900],
      ['monthly', 0, 240],
      ['hourly', 3600, 2000],
      ['weekly', 7 * 86_400, 400],
    ];
    for (const [name, step, n] of series) {
      const start = at('2019-01-01T00:00Z');
      const times = Array.from({ length: n }, (_, i) =>
        step ? start + i * step : Date.UTC(2000, i, 1) / 1000,
      );
      const ws = times.map((t, i) =>
        tickWeight(fmt.partsOf(t), i ? fmt.partsOf(times[i - 1]!) : null),
      );
      for (const spacing of [3, 5, 8, 13, 22, 40, 70]) {
        const margin = Math.ceil(90 / spacing);
        const labelled = (from: number, to: number) => {
          const a = Math.max(0, from - margin);
          const b = Math.min(n - 1, to + margin);
          const idx = Array.from({ length: b - a + 1 }, (_, k) => a + k);
          return pickTicks(
            idx.map((i) => i * spacing),
            idx.map((i) => ws[i]!),
            90,
          )
            .map((k) => idx[k]!)
            .filter((i) => i >= from && i <= to);
        };
        const width = Math.floor(900 / spacing);
        let moved = 0;
        let total = 0;
        for (let from = margin; from + width + 1 < n - margin; from += 1) {
          const now = new Set(labelled(from, from + width).filter((i) => i > from));
          const next = new Set(
            labelled(from + 1, from + width + 1).filter((i) => i <= from + width),
          );
          total += now.size;
          for (const i of now) if (!next.has(i)) moved++;
        }
        // Irregular calendars leave a few choices near the edge.
        expect(moved / Math.max(1, total), `${name} at ${spacing}px`).toBeLessThan(0.02);
      }
    }
  });

  it('pickTicks keeps a minimum gap and prefers heavier ticks', () => {
    const xs = [0, 30, 60, 90, 120, 150, 180];
    const ws = [10, 10, 50, 10, 10, 10, 90];
    const picked = pickTicks(xs, ws, 80);
    expect(picked).toContain(6);
    expect(picked).toContain(2);
    const px = picked.map((i) => xs[i]!);
    for (let i = 1; i < px.length; i++) expect(px[i]! - px[i - 1]!).toBeGreaterThanOrEqual(80);
  });
});

describe('formatters', () => {
  it('prices use a real minus and no negative zero', () => {
    const f = priceFormatter(2);
    expect(f.format(-1.5)).toBe('−1.50');
    expect(f.format(-0.001)).toBe('0.00');
    expect(f.format(NaN)).toBe('');
  });

  it('volumes are compact', () => {
    const f = volumeFormatter();
    expect(f.format(1234)).toBe('1.23K');
    expect(f.format(5_000_000)).toBe('5M');
    expect(f.format(7.891e9)).toBe('7.89B');
    expect(f.format(12.5)).toBe('12.5');
  });

  it('percent', () => {
    expect(percentFormatter().format(3.14159)).toBe('3.14%');
  });
});

describe('layoutTags', () => {
  it('spreads overlapping axis tags apart and keeps them in the pane', () => {
    const tags = [{ coordinate: 50 }, { coordinate: 52 }, { coordinate: 55 }, { coordinate: 199 }];
    const out = layoutTags(tags, 200);
    const ys = out.map((t) => t.y);
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(18);
    expect(Math.max(...ys) + 9).toBeLessThanOrEqual(200);
  });

  it('keeps pinned drawing tags on their coordinate when the axis is crowded', () => {
    const out = layoutTags(
      [
        { coordinate: 40 },
        { coordinate: 42, pinned: true },
        { coordinate: 44 },
        { coordinate: 46, pinned: true },
      ],
      200,
    );
    const pinned = out.filter((t) => t.pinned);
    expect(pinned.map((t) => t.y)).toEqual([42, 46]);
  });
});

describe('labels', () => {
  it('groups thousands in prices', () => {
    expect(priceFormatter(2).format(65000)).toBe('65,000.00');
    expect(priceFormatter(0).format(-1234567)).toBe('−1,234,567');
    expect(priceFormatter(4).format(0.1234)).toBe('0.1234');
  });

  it('crosshair time: date only on daily bars, seconds on sub-minute bars', () => {
    const fmt = new TimeFormat('UTC');
    const t = Date.parse('2026-11-28T06:00:05Z') / 1000;
    expect(fmt.full(t, 3600)).toMatch(/28 .*'26 {2}06:00$/);
    expect(fmt.full(t, 86_400)).toMatch(/28 .*'26$/);
    expect(fmt.full(t, 1)).toMatch(/06:00:05$/);
  });
});
