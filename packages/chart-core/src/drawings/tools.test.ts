import { describe, expect, it } from 'vitest';
import { TOOL_IDS } from './model';
import { TOOLS, TOOL_BY_ID, toolCapabilities } from './tools';
import { fibExtensionPrices, FIB_TIME_ZONES } from './tools-more';
import type { DrawContext } from './draw-utils';

const rect = { left: 0, top: 0, right: 500, bottom: 300 };
const hit = (
  id: (typeof TOOL_IDS)[number],
  pts: { x: number; y: number }[],
  p: { x: number; y: number },
) =>
  TOOL_BY_ID.get(id)!.hit({
    pts,
    p,
    rect,
    tol: 5,
    drawing: {},
    // Price = 300 - y: a linear scale where y and price are interchangeable.
    data: pts.map((q) => ({ time: q.x, price: 300 - q.y })),
    priceToY: (price) => 300 - price,
  });

/** A canvas context that accepts every call (draw smoke tests). */
const ctx = new Proxy(
  {},
  {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 30 }) : () => undefined),
    set: () => true,
  },
) as unknown as CanvasRenderingContext2D;

describe('drawing tools', () => {
  it('defines every tool id exactly once', () => {
    expect(TOOLS.map((t) => t.id).sort()).toEqual([...TOOL_IDS].sort());
  });

  it('segment vs ray vs extended line hit testing', () => {
    const pts = [
      { x: 100, y: 100 },
      { x: 200, y: 100 },
    ];
    expect(hit('trend-line', pts, { x: 150, y: 103 })).toBe(true);
    expect(hit('trend-line', pts, { x: 300, y: 100 })).toBe(false);
    expect(hit('ray', pts, { x: 300, y: 100 })).toBe(true);
    expect(hit('ray', pts, { x: 50, y: 100 })).toBe(false);
    expect(hit('extended-line', pts, { x: 50, y: 100 })).toBe(true);
  });

  it('horizontal and vertical lines span the pane', () => {
    expect(hit('horizontal-line', [{ x: 100, y: 50 }], { x: 480, y: 52 })).toBe(true);
    expect(hit('horizontal-ray', [{ x: 100, y: 50 }], { x: 20, y: 50 })).toBe(false);
    expect(hit('vertical-line', [{ x: 100, y: 50 }], { x: 102, y: 280 })).toBe(true);
  });

  it('path is open-ended, hit-tests every segment, and takes the line settings', () => {
    const def = TOOL_BY_ID.get('path')!;
    expect(def.open?.maxPoints).toBeGreaterThan(2);
    expect(def.clicks).toBe(2);
    const pts = [
      { x: 50, y: 200 },
      { x: 150, y: 100 },
      { x: 250, y: 200 },
      { x: 350, y: 100 },
    ];
    expect(hit('path', pts, { x: 100, y: 150 })).toBe(true); // first segment
    expect(hit('path', pts, { x: 300, y: 150 })).toBe(true); // last segment
    expect(hit('path', pts, { x: 200, y: 100 })).toBe(false); // between the peaks
    expect(hit('path', pts, { x: 450, y: 100 })).toBe(false); // open: no extension
    expect(toolCapabilities('path')).toMatchObject({ freehand: false, dash: true, fill: false });
  });

  it('positions derive a 2:1 stop and keep target/stop on one edge', () => {
    const long = TOOL_BY_ID.get('long-position')!;
    const pts = long.complete!([
      { time: 0, price: 100 },
      { time: 3600, price: 110 },
    ]);
    expect(pts[2]).toEqual({ time: 3600, price: 95 });
    const moved = long.constrain!([pts[0]!, { time: 7200, price: 112 }, pts[2]!], 1);
    expect(moved[2]!.time).toBe(7200);
  });

  it('positions keep their side whichever way the second click goes', () => {
    const long = TOOL_BY_ID.get('long-position')!.complete!;
    const short = TOOL_BY_ID.get('short-position')!.complete!;
    const down = [
      { time: 0, price: 100 },
      { time: 3600, price: 90 },
    ];
    expect(long(down).map((p) => p.price)).toEqual([100, 110, 95]);
    const up = [
      { time: 0, price: 100 },
      { time: 3600, price: 110 },
    ];
    expect(short(up).map((p) => p.price)).toEqual([100, 90, 105]);
  });

  it('every tool draws and hit-tests with its full point count and while being placed', () => {
    for (const t of TOOLS) {
      const n = t.freehand || t.open ? 5 : t.clicks;
      for (let k = 1; k <= n; k++) {
        const pts = Array.from({ length: k }, (_, i) => ({ x: 50 + i * 40, y: i % 2 ? 80 : 200 }));
        const data = pts.map((q) => ({ time: q.x, price: 300 - q.y }));
        const full = k === n ? (t.complete?.(data) ?? data) : data;
        const c: DrawContext = {
          ctx,
          pts: full.map((d) => ({ x: d.time, y: 300 - d.price })),
          data: full,
          rect,
          style: { color: '#2f8cf0', width: 2, dash: 'solid' },
          drawing: { text: t.defaultText },
          formatPrice: (v) => v.toFixed(2),
          barsBetween: () => 3,
          priceToY: (v) => 300 - v,
          colors: { up: '#0f0', down: '#f00', text: '#fff', labelBg: '#000' },
        };
        expect(() => t.draw(c), `${t.id} with ${k} points`).not.toThrow();
        expect(typeof hit(t.id, c.pts, { x: 60, y: 190 })).toBe('boolean');
      }
    }
  });

  it('pitchfork: median from the handle through the midpoint of the swing, tines parallel', () => {
    const pts = [
      { x: 100, y: 150 },
      { x: 200, y: 100 },
      { x: 200, y: 200 },
    ];
    // Median: y = 150 to the right, beyond the midpoint (200, 150).
    expect(hit('pitchfork', pts, { x: 400, y: 151 })).toBe(true);
    // Upper tine through (200, 100), horizontal too.
    expect(hit('pitchfork', pts, { x: 450, y: 100 })).toBe(true);
    expect(hit('pitchfork', pts, { x: 450, y: 125 })).toBe(false);
    // Schiff: the median starts half-way to p1 in price, so it slopes down from (100, 125).
    expect(hit('schiff-pitchfork', pts, { x: 300, y: 175 })).toBe(true);
  });

  it('trend-based Fib extension projects the A→B move from C', () => {
    const levels = fibExtensionPrices(100, 150, 120);
    expect(levels.find((l) => l.level === 1)!.price).toBe(170);
    expect(levels.find((l) => l.level === 1.618)!.price).toBeCloseTo(200.9, 9);
    // Level 1 at price 170 → y 130, drawn from C's x rightwards.
    const pts = [
      { x: 100, y: 200 },
      { x: 200, y: 150 },
      { x: 250, y: 180 },
    ];
    expect(hit('fib-extension', pts, { x: 300, y: 130 })).toBe(true);
    expect(hit('fib-extension', pts, { x: 300, y: 140 })).toBe(false);
  });

  it('Fib time zones repeat the A→B span at Fibonacci multiples', () => {
    expect(FIB_TIME_ZONES.slice(0, 8)).toEqual([0, 1, 2, 3, 5, 8, 13, 21]);
    const pts = [
      { x: 10, y: 100 },
      { x: 30, y: 100 },
    ];
    expect(hit('fib-time-zone', pts, { x: 110, y: 5 })).toBe(true); // 5 × 20
    expect(hit('fib-time-zone', pts, { x: 90, y: 5 })).toBe(false); // 4 × 20
  });

  it('Gann fan: the 1×1 line passes through B, the 2×1 reaches its price in half the time', () => {
    const pts = [
      { x: 0, y: 200 },
      { x: 100, y: 100 },
    ];
    expect(hit('gann-fan', pts, { x: 150, y: 50 })).toBe(true);
    expect(hit('gann-fan', pts, { x: 50, y: 100 })).toBe(true);
    expect(hit('gann-fan', pts, { x: 100, y: 130 })).toBe(false);
  });

  it('patterns hit along their legs; shapes hit inside', () => {
    const xabcd = [
      { x: 0, y: 200 },
      { x: 50, y: 50 },
      { x: 100, y: 150 },
      { x: 150, y: 80 },
      { x: 200, y: 180 },
    ];
    expect(hit('xabcd', xabcd, { x: 25, y: 125 })).toBe(true);
    expect(hit('xabcd', xabcd, { x: 25, y: 20 })).toBe(false);
    const tri = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 100 },
    ];
    expect(hit('triangle', tri, { x: 50, y: 30 })).toBe(true);
    expect(hit('triangle', tri, { x: 95, y: 90 })).toBe(false);
    expect(hit('brush', tri, { x: 75, y: 50 })).toBe(true);
  });

  it('text-carrying tools declare their default text', () => {
    expect(TOOL_BY_ID.get('text')!.defaultText).toBe('Text');
    expect(TOOL_BY_ID.get('callout')!.defaultText).toBe('Callout');
    expect(TOOL_BY_ID.get('arrow-up')!.defaultText).toBe('');
    expect(TOOL_BY_ID.get('trend-line')!.defaultText).toBeUndefined();
  });
});

describe('Fibonacci on linear and log scales', () => {
  /** Records the y of every horizontal segment drawn. */
  function levelYs(id: 'fib-retracement', logLevels: boolean, priceToY: (p: number) => number) {
    const ys: number[] = [];
    let from: { x: number; y: number } | null = null;
    const rec = new Proxy(
      {},
      {
        get: (_t, k) =>
          k === 'measureText'
            ? () => ({ width: 30 })
            : k === 'moveTo'
              ? (x: number, y: number) => (from = { x, y })
              : k === 'lineTo'
                ? (_x: number, y: number) => {
                    if (from && Math.abs(from.y - y) < 1e-9) ys.push(y);
                  }
                : () => undefined,
        set: () => true,
      },
    ) as CanvasRenderingContext2D;
    const data = [
      { time: 0, price: 200 },
      { time: 10, price: 100 },
    ];
    TOOL_BY_ID.get(id)!.draw({
      ctx: rec,
      pts: data.map((d) => ({ x: d.time * 10, y: priceToY(d.price) })),
      data,
      rect,
      style: { color: '#fff', width: 1, dash: 'solid' },
      drawing: { options: { logLevels } },
      formatPrice: String,
      barsBetween: () => 0,
      priceToY,
      colors: { text: '#fff', labelBg: '#000' },
    } as unknown as DrawContext);
    return ys;
  }
  // A log price scale: y proportional to -ln(price).
  const logY = (p: number) => 1000 - 100 * Math.log(p);

  it('places linear levels at their price on a log scale (positioned through priceToY)', () => {
    const ys = levelYs('fib-retracement', false, logY);
    // Level 0.5 of 200 → 100 is the arithmetic midpoint 150, wherever the scale puts it.
    expect(ys).toContainEqual(logY(150));
  });

  it('log levels split the move in log space (0.5 = geometric mean)', () => {
    const ys = levelYs('fib-retracement', true, logY);
    expect(ys.some((y) => Math.abs(y - logY(Math.sqrt(200 * 100))) < 1e-9)).toBe(true);
    const ext = fibExtensionPrices(100, 200, 150, [1], true);
    expect(ext[0]!.price).toBeCloseTo(300, 9); // ×2 from C
    expect(fibExtensionPrices(100, 200, 150, [1], false)[0]!.price).toBe(250);
  });
});
