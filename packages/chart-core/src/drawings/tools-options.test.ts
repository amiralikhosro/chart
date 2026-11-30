import { describe, expect, it } from 'vitest';
import type { DrawContext } from './draw-utils';
import type { DrawingOptions, ToolId } from './model';
import { axisPricesOn, positionSizing, pricesOn } from './draw-utils';
import { TOOL_BY_ID, effectiveExtension, toolCapabilities } from './tools';

const rect = { left: 0, top: 0, right: 500, bottom: 300 };

/** Draws a tool on a recording canvas: what was filled, written and stroked horizontally. */
function render(
  id: ToolId,
  options: DrawingOptions | undefined,
  data: { time: number; price: number }[],
  focused = true,
) {
  const fills: { x: number; y: number; w: number; h: number }[] = [];
  const texts: string[] = [];
  const hlines: { x1: number; x2: number; y: number }[] = [];
  const segs: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
  const widths: number[] = [];
  const strokes: string[] = [];
  let from: { x: number; y: number } | null = null;
  const ctx = new Proxy(
    {},
    {
      get: (_t, k) => {
        if (k === 'measureText') return () => ({ width: 30 });
        if (k === 'fillRect')
          return (x: number, y: number, w: number, h: number) => fills.push({ x, y, w, h });
        if (k === 'fillText') return (t: string) => texts.push(t);
        if (k === 'moveTo') return (x: number, y: number) => (from = { x, y });
        if (k === 'lineTo')
          return (x: number, y: number) => {
            if (from) segs.push({ from, to: { x, y } });
            if (from && Math.abs(from.y - y) < 1e-9)
              hlines.push({ x1: Math.min(from.x, x), x2: Math.max(from.x, x), y });
          };
        return () => undefined;
      },
      set: (_t, k, v) => {
        if (k === 'lineWidth') widths.push(v as number);
        if (k === 'strokeStyle') strokes.push(String(v));
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  const priceToY = (p: number) => 300 - p;
  TOOL_BY_ID.get(id)!.draw({
    ctx,
    pts: data.map((d) => ({ x: d.time * 10, y: priceToY(d.price) })),
    data,
    rect,
    style: { color: '#2f8cf0', width: 1, dash: 'solid' },
    drawing: options ? { options } : {},
    formatPrice: (p: number) => `$${p}`,
    barsBetween: () => 0,
    priceToY,
    colors: { up: '#0f0', down: '#f00', text: '#fff', labelBg: '#000' },
    focused,
  } as unknown as DrawContext);
  return { fills, texts, hlines, segs, widths, strokes };
}

const AB = [
  { time: 10, price: 100 },
  { time: 20, price: 200 },
];
const ABC = [...AB, { time: 30, price: 150 }];

describe('extension', () => {
  it('lines, info/angle lines and Fib retracement/extension offer extend left/right', () => {
    for (const id of [
      'trend-line',
      'ray',
      'extended-line',
      'arrow',
      'info-line',
      'trend-angle',
      'fib-retracement',
      'fib-extension',
    ] as const)
      expect(toolCapabilities(id).extend).toBe(true);
    expect(toolCapabilities('rectangle').extend).toBe(false);
  });

  it('defaults follow the tool, mapped to screen sides by point order', () => {
    const pts = (t1: number, t2: number) => [
      { time: t1, price: 1 },
      { time: t2, price: 2 },
    ];
    expect(effectiveExtension({ tool: 'trend-line', points: pts(1, 2) })).toEqual({
      left: false,
      right: false,
    });
    expect(effectiveExtension({ tool: 'ray', points: pts(1, 2) })).toEqual({
      left: false,
      right: true,
    });
    expect(effectiveExtension({ tool: 'ray', points: pts(2, 1) })).toEqual({
      left: true,
      right: false,
    });
    expect(effectiveExtension({ tool: 'extended-line', points: pts(1, 2) })).toEqual({
      left: true,
      right: true,
    });
  });

  it("the drawing's own left/right wins over the default", () => {
    const points = [
      { time: 1, price: 1 },
      { time: 2, price: 2 },
    ];
    expect(
      effectiveExtension({ tool: 'trend-line', points, options: { extendLeft: true } }),
    ).toEqual({ left: true, right: false });
    expect(effectiveExtension({ tool: 'ray', points, options: { extendRight: false } })).toEqual({
      left: false,
      right: false,
    });
  });

  it('Fib retracement levels reach the pane edges when extended', () => {
    const plain = render('fib-retracement', undefined, AB).hlines;
    expect(Math.min(...plain.map((l) => l.x1))).toBe(100);
    expect(Math.max(...plain.map((l) => l.x2))).toBe(200);
    const wide = render('fib-retracement', { extendLeft: true, extendRight: true }, AB).hlines;
    expect(wide.filter((l) => l.x1 === 0 && l.x2 === 500).length).toBeGreaterThan(0);
  });

  it('Fib extension levels extend right to the pane edge', () => {
    const lines = render('fib-extension', { extendRight: true }, ABC).hlines;
    expect(lines.some((l) => l.x1 === 300 && l.x2 === 500)).toBe(true);
  });
});

describe('price visibility', () => {
  it('is offered where prices are drawn', () => {
    for (const id of [
      'horizontal-line',
      'fib-retracement',
      'long-position',
      'price-range',
    ] as const)
      expect(toolCapabilities(id).prices).toBe(true);
    expect(toolCapabilities('rectangle').prices).toBe(false);
  });

  it('Fib labels keep the level but drop the price when prices are off', () => {
    expect(render('fib-retracement', undefined, AB).texts.some((t) => t.includes('$'))).toBe(true);
    const off = render('fib-retracement', { showPrices: false }, AB).texts;
    expect(off.length).toBeGreaterThan(0);
    expect(off.some((t) => t.includes('$'))).toBe(false);
  });

  it('a horizontal line follows showPrices, and showLabels for older drawings', () => {
    const one = [{ time: 10, price: 100 }];
    expect(render('horizontal-line', undefined, one).texts).toEqual(['$100']);
    expect(render('horizontal-line', { showPrices: false }, one).texts).toEqual([]);
    expect(render('horizontal-line', { showLabels: false }, one).texts).toEqual([]);
    expect(render('horizontal-line', { showLabels: false, showPrices: true }, one).texts).toEqual([
      '$100',
    ]);
  });
});

describe('Fib background', () => {
  it('is an option on the Fib tools that draw bands, off by default', () => {
    for (const id of ['fib-retracement', 'fib-extension', 'fib-channel'] as const) {
      expect(toolCapabilities(id).fillToggle).toBe(true);
      expect(toolCapabilities(id).fill).toBe(true);
    }
    expect(toolCapabilities('rectangle').fillToggle).toBe(false);
  });

  it('fills a band between each pair of levels only when turned on', () => {
    expect(render('fib-retracement', undefined, AB).fills).toEqual([]);
    expect(render('fib-retracement', { showFill: false }, AB).fills).toEqual([]);
    const on = render('fib-retracement', { showFill: true }, AB).fills;
    expect(on).toHaveLength(6); // 7 default levels → 6 bands
    expect(on.every((f) => f.x === 100 && f.w === 100)).toBe(true);
    expect(render('fib-extension', { showFill: true }, ABC).fills.length).toBeGreaterThan(0);
  });
});

describe('Fib per-level background', () => {
  const lv = (value: number, extra: Partial<{ fill: boolean; color: string }> = {}) => ({
    value,
    enabled: true,
    ...extra,
  });

  it('a level fills only its own band, below it, when the master switch is off', () => {
    const levels = [lv(0), lv(0.5, { fill: true }), lv(1)];
    const fills = render('fib-retracement', { levels }, AB).fills;
    // AB: level 1 at price 100 (y 200), 0.5 at 150 (y 150), 0 at 200 (y 100).
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({ y: 100, h: 50 }); // the band between levels 0 and 0.5
  });

  it("a level's own fill:false beats the drawing's showFill", () => {
    const levels = [lv(0), lv(0.5, { fill: false }), lv(1)];
    const fills = render('fib-retracement', { showFill: true, levels }, AB).fills;
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({ y: 150, h: 50 }); // only the 0.5 → 1 band
  });

  it('bands pair levels by value, whatever order they are listed in', () => {
    const levels = [lv(1, { fill: true }), lv(0), lv(0.5, { fill: true })];
    const fills = render('fib-retracement', { levels }, AB).fills;
    expect(fills.map((f) => [f.y, f.h]).sort()).toEqual([
      [100, 50],
      [150, 50],
    ]);
  });

  it('a disabled level neither draws nor splits a band', () => {
    const levels = [lv(0), { ...lv(0.5, { fill: true }), enabled: false }, lv(1, { fill: true })];
    const fills = render('fib-retracement', { levels }, AB).fills;
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({ y: 100, h: 100 }); // 0 → 1 as one band
  });

  it('works on the extension tool too', () => {
    const levels = [lv(0), lv(1, { fill: true }), lv(2)];
    expect(render('fib-extension', { levels }, ABC).fills).toHaveLength(1);
  });
});

describe('channel extension and pattern labels', () => {
  it('parallel channels and Fib channels offer extend left/right', () => {
    expect(toolCapabilities('parallel-channel').extend).toBe(true);
    expect(toolCapabilities('fib-channel').extend).toBe(true);
    // The Fib channel runs past its second point unless told otherwise.
    expect(effectiveExtension({ tool: 'fib-channel', points: AB })).toEqual({
      left: false,
      right: true,
    });
  });

  it('a parallel channel reaches the pane edges when extended', () => {
    const flat = [
      { time: 10, price: 100 },
      { time: 20, price: 100 },
      { time: 30, price: 150 },
    ];
    const plain = render('parallel-channel', undefined, flat).hlines;
    expect(Math.min(...plain.map((l) => l.x1))).toBe(100);
    expect(Math.max(...plain.map((l) => l.x2))).toBe(200);
    const wide = render('parallel-channel', { extendLeft: true, extendRight: true }, flat).hlines;
    expect(wide.filter((l) => l.x1 === 0 && l.x2 === 500).length).toBeGreaterThanOrEqual(2);
  });

  it('pattern point names follow the labels switch', () => {
    const pts = [
      { time: 1, price: 10 },
      { time: 2, price: 20 },
      { time: 3, price: 15 },
      { time: 4, price: 25 },
    ];
    expect(toolCapabilities('elliott-correction').labels).toBe(true);
    expect(render('elliott-correction', undefined, pts).texts).toContain('A');
    expect(render('elliott-correction', { showLabels: false }, pts).texts).toEqual([]);
  });
});

describe('Fib reverse, trend line and percent labels', () => {
  const lv = (value: number) => ({ value, enabled: true });
  const ends = [lv(0), lv(1)];

  it('are offered on the Fib tools that support them', () => {
    for (const id of ['fib-retracement', 'fib-extension', 'fib-channel'] as const)
      expect(toolCapabilities(id).fibReverse).toBe(true);
    expect(toolCapabilities('fib-retracement').trendLine).toBe(true);
    expect(toolCapabilities('fib-fan').trendLine).toBe(false);
    expect(toolCapabilities('fib-fan').percentLevels).toBe(true);
    expect(toolCapabilities('rectangle').percentLevels).toBe(false);
  });

  it('reverse puts level 0 at the first point', () => {
    expect(render('fib-retracement', { levels: ends }, AB).texts).toEqual(['0 ($200)', '1 ($100)']);
    expect(render('fib-retracement', { levels: ends, fibReverse: true }, AB).texts).toEqual([
      '0 ($100)',
      '1 ($200)',
    ]);
  });

  it('reverse flips the extension projection and the channel levels', () => {
    // A→B is +100 from C=150: level 1 projects to 250, or 50 reversed.
    expect(render('fib-extension', { levels: [lv(1)] }, ABC).texts).toEqual(['1 ($250)']);
    expect(render('fib-extension', { levels: [lv(1)], fibReverse: true }, ABC).texts).toEqual([
      '1 ($50)',
    ]);
    const ys = (o?: DrawingOptions) =>
      render('fib-channel', { levels: [lv(0), lv(1)], ...o }, ABC).hlines.length;
    expect(ys({ fibReverse: true })).toBe(ys());
  });

  it('the trend line can be hidden without touching the levels', () => {
    const diag = (o?: DrawingOptions) =>
      render('fib-retracement', o, AB).segs.filter((s) => s.from.y !== s.to.y).length;
    expect(diag()).toBe(1);
    expect(diag({ showTrendLine: false })).toBe(0);
    expect(render('fib-retracement', { showTrendLine: false }, AB).hlines).toHaveLength(7);
    const ext = (o?: DrawingOptions) =>
      render('fib-extension', o, ABC).segs.filter((s) => s.from.y !== s.to.y).length;
    expect(ext()).toBe(2);
    expect(ext({ showTrendLine: false })).toBe(0);
  });

  it('percent labels replace ratios, and keep prices when those are on', () => {
    const o = { levels: [lv(0.618)], levelsAsPercent: true };
    expect(render('fib-retracement', o, AB).texts).toEqual(['61.8% ($138.2)']);
    expect(render('fib-retracement', { ...o, showPrices: false }, AB).texts).toEqual(['61.8%']);
    expect(render('fib-channel', { levels: [lv(0.5)], levelsAsPercent: true }, ABC).texts).toEqual([
      '50%',
    ]);
  });
});

describe('position sizing', () => {
  it('sizes the quantity from the account risk and the entry→stop distance', () => {
    const s = positionSizing(100, 110, 95, { accountSize: 10_000, riskPercent: 2 })!;
    expect(s.quantity).toBe(40); // 200 at risk / 5 per unit
    expect(s.riskAmount).toBe(200);
    expect(s.rewardAmount).toBe(400);
    expect(s.riskOfAccount).toBe(2);
  });

  it('risks 1% by default, and a fixed quantity overrides the risk sizing', () => {
    expect(positionSizing(100, 110, 95, { accountSize: 10_000 })!.riskAmount).toBe(100);
    const fixed = positionSizing(100, 110, 95, { accountSize: 10_000, quantity: 10 })!;
    expect(fixed).toMatchObject({ quantity: 10, riskAmount: 50, riskOfAccount: 0.5 });
    expect(positionSizing(100, 110, 95, { quantity: 10 })!.riskOfAccount).toBeNull();
  });

  it('is off without an account size or quantity, or with a zero-risk stop', () => {
    expect(positionSizing(100, 110, 95, undefined)).toBeNull();
    expect(positionSizing(100, 110, 95, { riskPercent: 5 })).toBeNull();
    expect(positionSizing(100, 110, 100, { accountSize: 1000 })).toBeNull();
  });

  it('the position tools show sizing only when focused, and only once set', () => {
    const pts = [
      { time: 10, price: 100 },
      { time: 20, price: 110 },
      { time: 20, price: 95 },
    ];
    expect(toolCapabilities('long-position').position).toBe(true);
    expect(toolCapabilities('short-position').position).toBe(true);
    expect(toolCapabilities('rectangle').position).toBe(false);
    const plain = render('long-position', undefined, pts, true).texts;
    expect(plain.some((t) => t.startsWith('Qty'))).toBe(false);
    expect(plain.some((t) => t.includes('R:R'))).toBe(true);
    const sized = render(
      'long-position',
      { accountSize: 10_000, riskPercent: 1 },
      pts,
      true,
    ).texts;
    expect(sized).toContain('Qty 20 · Risk 100 (1%)');
    expect(sized.some((t) => t.startsWith('Target') && t.endsWith('+200'))).toBe(true);
    expect(sized.some((t) => t.startsWith('Stop') && t.endsWith('−100'))).toBe(true);
    // Unfocused: Target/Stop stay, R:R and Qty stay off.
    const idle = render(
      'long-position',
      { accountSize: 10_000, riskPercent: 1 },
      pts,
      false,
    ).texts;
    expect(idle.some((t) => t.includes('R:R'))).toBe(false);
    expect(idle.some((t) => t.startsWith('Qty'))).toBe(false);
    expect(idle.some((t) => t.startsWith('Target'))).toBe(true);
    expect(idle.some((t) => t.endsWith('+200'))).toBe(false);
  });
});

describe('highlighter', () => {
  const stroke = [
    { time: 5, price: 100 },
    { time: 10, price: 120 },
    { time: 15, price: 110 },
  ];

  it('is a freehand tool with fill (ink) settings and no dash or coordinates list', () => {
    const def = TOOL_BY_ID.get('highlighter')!;
    expect(def.freehand).toBe(true);
    expect(def.anchors).toBe(false);
    const caps = toolCapabilities('highlighter');
    expect(caps).toMatchObject({ fill: true, freehand: true, dash: false });
    expect(toolCapabilities('brush')).toMatchObject({ freehand: true, dash: true });
    expect(toolCapabilities('trend-line').freehand).toBe(false);
  });

  it('draws a wide translucent stroke that follows the fill color and opacity', () => {
    const r = render('highlighter', undefined, stroke);
    expect(r.widths).toContain(12); // width 1 → 12 px
    expect(r.strokes.at(-1)).toBe('rgba(47, 140, 240, 0.4)');
    const custom = render('highlighter', { fillColor: '#ff0000', fillOpacity: 0.25 }, stroke);
    expect(custom.strokes.at(-1)).toBe('rgba(255, 0, 0, 0.25)');
  });

  it('is hit across the stroke width, not only on the center line', () => {
    const def = TOOL_BY_ID.get('highlighter')!;
    const pts = [
      { x: 50, y: 100 },
      { x: 150, y: 100 },
    ];
    const hit = (y: number, width: 1 | 4) =>
      def.hit({
        pts,
        p: { x: 100, y },
        rect,
        tol: 6,
        drawing: { style: { color: '#fff', width, dash: 'solid' } },
        data: [],
        priceToY: () => 0,
      });
    expect(hit(115, 4)).toBe(true); // 15 px away, 30 px stroke
    expect(hit(115, 1)).toBe(false); // 12 px stroke: reach is half (6) + tol (6)
    expect(hit(140, 4)).toBe(false);
  });
});

describe('price on chart vs price on scale', () => {
  const of = (options?: DrawingOptions) => ({ drawing: { options } });

  it('hides the horizontal line price on the chart while the scale keeps it', () => {
    const opts = { showPrices: false, showAxisPrices: true };
    expect(render('horizontal-line', opts, [{ time: 10, price: 100 }]).texts).toEqual([]);
    expect(pricesOn(of(opts))).toBe(false);
    expect(axisPricesOn(of(opts))).toBe(true);
  });

  it('lets the scale price go while the chart keeps it', () => {
    const opts = { showAxisPrices: false };
    expect(render('horizontal-line', opts, [{ time: 10, price: 100 }]).texts).toHaveLength(1);
    expect(axisPricesOn(of(opts))).toBe(false);
  });

  it('older drawings: the scale follows showPrices / showLabels', () => {
    expect(axisPricesOn(of(undefined))).toBe(true);
    expect(axisPricesOn(of({ showPrices: false }))).toBe(false);
    expect(axisPricesOn(of({ showLabels: false }))).toBe(false);
  });

  it('offers the scale toggle on price tools but not time-only or freehand ones', () => {
    expect(toolCapabilities('trend-line').axisPrices).toBe(true);
    expect(toolCapabilities('horizontal-line').axisPrices).toBe(true);
    expect(toolCapabilities('vertical-line').axisPrices).toBe(false);
    expect(toolCapabilities('brush').axisPrices).toBe(false);
  });
});
