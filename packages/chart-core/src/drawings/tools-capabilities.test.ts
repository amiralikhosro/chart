import { describe, expect, it } from 'vitest';
import type { DrawContext } from './draw-utils';
import { defaultFillOpacity, mainColorPatch } from './colors';
import type { DrawingOptions, DrawingStyle, ToolId } from './model';
import { TOOLS, TOOL_BY_ID, toolCapabilities } from './tools';

const BASE = [
  { time: 10, price: 100 },
  { time: 20, price: 200 },
  { time: 30, price: 150 },
  { time: 40, price: 220 },
  { time: 45, price: 120 },
  { time: 50, price: 190 },
  { time: 55, price: 130 },
];

/** Every canvas call and property write of one draw, as a string to compare. */
const STYLE: DrawingStyle = { color: '#2f8cf0', width: 1, dash: 'solid' };
function trace(id: ToolId, options: DrawingOptions | undefined, style = STYLE): string {
  const def = TOOL_BY_ID.get(id)!;
  const n = Math.max(def.clicks, def.open ? 4 : 0, def.freehand ? 4 : 0);
  const log: string[] = [];
  const ctx = new Proxy(
    {},
    {
      get: (_t, k) =>
        k === 'measureText'
          ? () => ({ width: 30 })
          : (...a: unknown[]) => void log.push(String(k) + JSON.stringify(a)),
      set: (_t, k, v) => {
        log.push(`set ${String(k)}=${String(v)}`);
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  const data = BASE.slice(0, n);
  const priceToY = (p: number) => 300 - p;
  def.draw({
    ctx,
    pts: data.map((d) => ({ x: d.time * 8, y: priceToY(d.price) })),
    data,
    rect: { left: 0, top: 0, right: 500, bottom: 300 },
    style,
    drawing: { text: 'hi', ...(options ? { options } : {}) },
    formatPrice: (p: number) => `$${p}`,
    barsBetween: () => 3,
    priceToY,
    colors: { up: '#0f0', down: '#f00', text: '#fff', labelBg: '#000' },
    profile: () => null,
  } as unknown as DrawContext);
  return log.join('|');
}

const changes = (id: ToolId, o: DrawingOptions) => trace(id, o) !== trace(id, undefined);

describe('tool capabilities match what the tools draw', () => {
  it('every option a tool reacts to is offered in its settings', () => {
    const missing: string[] = [];
    for (const { id } of TOOLS) {
      if (id === 'fixed-range-volume-profile') continue; // needs a real profile to draw
      const c = toolCapabilities(id);
      const checks: [boolean, string, DrawingOptions][] = [
        [c.extend, 'extend', { extendLeft: true, extendRight: true }],
        [c.fill, 'fill', { fillOpacity: 0.77 }],
        [c.fillColor, 'fillColor', { fillColor: '#ff0000' }],
        [c.labels || c.prices, 'labels/prices', { showLabels: false }],
        [c.prices, 'prices', { showPrices: false }],
        [!!c.levels, 'levels', { levels: [{ value: 0.3, enabled: true }] }],
      ];
      for (const [offered, name, o] of checks) {
        if (!offered && changes(id, o)) missing.push(`${id}: ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every offered fill, label and level setting actually changes the drawing', () => {
    const dead: string[] = [];
    for (const { id } of TOOLS) {
      if (id === 'fixed-range-volume-profile') continue;
      const c = toolCapabilities(id);
      if (c.fill && !changes(id, { fillOpacity: 0.77 })) dead.push(`${id}: fill`);
      if (c.fillColor && !changes(id, { fillColor: '#ff0000' })) dead.push(`${id}: fillColor`);
      if (c.labels && !changes(id, { showLabels: false })) dead.push(`${id}: labels`);
      if (c.levels && !changes(id, { levels: [{ value: 0.3, enabled: true }] }))
        dead.push(`${id}: levels`);
    }
    // Fib backgrounds only paint once switched on (the dialog gates the opacity on it).
    expect(dead.filter((x) => !/^fib-(retracement|extension|channel): fill$/.test(x))).toEqual([]);
  });
});

describe('newly exposed settings', () => {
  it('info and angle lines can hide their labels', () => {
    expect(toolCapabilities('info-line')).toMatchObject({ labels: true, prices: true });
    expect(toolCapabilities('trend-angle').labels).toBe(true);
    for (const id of ['info-line', 'trend-angle'] as const) {
      expect(trace(id, { showLabels: false })).not.toContain('fillText');
      expect(trace(id, undefined)).toContain('fillText');
    }
  });

  it('arrow marks and flags take a color and opacity (they ignored the line color)', () => {
    for (const id of ['arrow-up', 'arrow-down', 'flag'] as const)
      expect(toolCapabilities(id)).toMatchObject({ fill: true, fillColor: true });
    expect(trace('arrow-up', { fillColor: '#ff0000' })).toContain(
      'set fillStyle=rgba(255, 0, 0, 1)',
    );
    expect(trace('arrow-up', { fillColor: '#ff0000', fillOpacity: 0.5 })).toContain(
      'set fillStyle=rgba(255, 0, 0, 0.5)',
    );
  });

  it('callouts and price labels follow fill opacity', () => {
    for (const id of ['callout', 'price-label'] as const)
      expect(changes(id, { fillOpacity: 0.3 })).toBe(true);
  });

  it('positions edit the opacity and color of each zone', () => {
    for (const id of ['long-position', 'short-position'] as const) {
      expect(toolCapabilities(id)).toMatchObject({ fill: true, fillColor: false });
      expect(trace(id, { fillOpacity: 0.5 })).toContain('set fillStyle=rgba(0, 255, 0, 0.5)');
      const own = trace(id, { targetColor: '#0000ff', stopColor: '#ffff00' });
      expect(own).toContain('set fillStyle=rgba(0, 0, 255, 0.18)');
      expect(own).toContain('set fillStyle=rgba(255, 255, 0, 0.18)');
    }
  });

  it('fib time zones and Gann fans have editable levels', () => {
    expect(toolCapabilities('fib-time-zone').levels).toEqual([
      0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89,
    ]);
    expect(toolCapabilities('gann-fan').levels).toHaveLength(9);
    // Named levels (zone number, 1×2) have no % mode.
    expect(toolCapabilities('fib-time-zone').percentLevels).toBe(false);
    expect(toolCapabilities('gann-fan').percentLevels).toBe(false);
    expect(toolCapabilities('fib-circles').percentLevels).toBe(true);
    const only = { levels: [{ value: 4, enabled: true }] };
    expect(trace('fib-time-zone', only)).toContain('fillText["4"');
    expect(trace('fib-time-zone', only)).not.toContain('fillText["13"');
  });

  it('a Gann fan drops non-positive ratios instead of dividing by them', () => {
    const o = {
      levels: [
        { value: 0, enabled: true },
        { value: -2, enabled: true },
        { value: 1, enabled: true },
      ],
    };
    expect(trace('gann-fan', o)).not.toMatch(/NaN|Infinity|null/);
  });
});

describe('colors', () => {
  const tools = TOOLS.filter((t) => t.id !== 'fixed-range-volume-profile').map((t) => t.id);

  it('changing the main color always changes the drawing, also over level colors', () => {
    const dead = tools.filter((id) => {
      const levels = toolCapabilities(id).levels?.map((value) => ({
        value,
        enabled: true,
        color: '#00ff00',
      }));
      const options = levels ? { levels } : {};
      const next = mainColorPatch({ tool: id, style: STYLE, options }, '#ff0000');
      return !/#ff0000|rgba\(255, 0, 0, /.test(trace(id, next.options, next.style));
    });
    expect(dead).toEqual([]);
  });

  it('a new border color leaves the background as it was', () => {
    const next = mainColorPatch({ tool: 'rectangle', style: STYLE }, '#ff0000');
    const drawn = trace('rectangle', next.options, next.style);
    expect(drawn).toContain('set strokeStyle=#ff0000');
    expect(drawn).toContain('set fillStyle=rgba(47, 140, 240, 0.12)');
    // A chosen background stays too.
    const own = { tool: 'rectangle' as const, style: STYLE, options: { fillColor: '#00ff00' } };
    expect(mainColorPatch(own, '#ff0000').options?.fillColor).toBe('#00ff00');
  });

  it('the default background opacity is the one the tool draws', () => {
    const wrong = tools.filter((id) => {
      const c = toolCapabilities(id);
      return c.fill && !c.fillToggle && changes(id, { fillOpacity: defaultFillOpacity(id) });
    });
    expect(wrong).toEqual([]);
  });

  it('line width and style are offered exactly where they apply', () => {
    const wrong: string[] = [];
    for (const id of tools) {
      const c = toolCapabilities(id);
      // Text boxes have a border once their background has its own color.
      const o = c.fillColor ? { fillColor: '#00ff00' } : undefined;
      const base = trace(id, o);
      if ((trace(id, o, { ...STYLE, width: 4 }) !== base) !== c.width) wrong.push(`${id}: width`);
      if ((trace(id, o, { ...STYLE, dash: 'dotted' }) !== base) !== c.dash)
        wrong.push(`${id}: dash`);
    }
    expect(wrong).toEqual([]);
  });
});
