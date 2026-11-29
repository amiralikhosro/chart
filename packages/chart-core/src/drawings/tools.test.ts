import { describe, expect, it } from 'vitest';
import { TOOL_IDS } from './model';
import { TOOLS, TOOL_BY_ID } from './tools';

const rect = { left: 0, top: 0, right: 500, bottom: 300 };
const hit = (
  id: (typeof TOOL_IDS)[number],
  pts: { x: number; y: number }[],
  p: { x: number; y: number },
) => TOOL_BY_ID.get(id)!.hit({ pts, p, rect, tol: 5, drawing: {} });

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
});
