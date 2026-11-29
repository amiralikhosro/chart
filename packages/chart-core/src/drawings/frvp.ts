import type { ProfileData } from '../profile-layer';
import { label, labelsOn, line, stroke, withAlpha, type ToolDef } from './draw-utils';

/** Defaults of the fixed range volume profile (TradingView-like). */
export const FRVP_DEFAULTS = { rows: 24, valueArea: 70, width: 30 } as const;

/** Prices of a profile's levels (the engine reports rows): POC mid-row, VA outer edges. */
export function profileLevels(prof: ProfileData): { poc: number; vah: number; val: number } {
  const step = (prof.high - prof.low) / Math.max(1, prof.rows.length);
  return {
    poc: prof.low + (prof.poc + 0.5) * step,
    vah: prof.low + (prof.valueAreaHigh + 1) * step,
    val: prof.low + prof.valueAreaLow * step,
  };
}

/** Rows of a profile laid out in pane px: one per price band, lowest first. */
export function profileRows(
  prof: ProfileData,
  priceToY: (p: number) => number | null,
  maxWidth: number,
): { y: number; h: number; w: number; inValueArea: boolean }[] {
  const n = prof.rows.length;
  if (n === 0 || !(prof.high > prof.low)) return [];
  const step = (prof.high - prof.low) / n;
  let max = 0;
  for (let i = 0; i < n; i++) max = Math.max(max, prof.rows[i]!);
  const out: { y: number; h: number; w: number; inValueArea: boolean }[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = prof.low + i * step;
    const p1 = p0 + step;
    const yTop = priceToY(p1);
    const yBottom = priceToY(p0);
    if (yTop === null || yBottom === null) continue;
    out.push({
      y: Math.min(yTop, yBottom),
      h: Math.abs(yBottom - yTop),
      w: max > 0 ? (prof.rows[i]! / max) * maxWidth : 0,
      inValueArea: i >= prof.valueAreaLow && i <= prof.valueAreaHigh,
    });
  }
  return out;
}

/**
 * Fixed range volume profile: two clicks pick a time range; the profile of the bars in it
 * (from the app's engine via `profile`) is drawn from the range's left edge, with the point
 * of control and the value area high/low. Resized from its left/right edges.
 */
export const fixedRangeVolumeProfile: ToolDef = {
  id: 'fixed-range-volume-profile',
  label: 'Fixed range volume profile',
  group: 'measure',
  clicks: 2,
  box: 'x',
  draw(c) {
    const [a, b] = c.pts;
    const [da, db] = c.data;
    if (!a || !b || !da || !db) return;
    const left = Math.min(a.x, b.x);
    const right = Math.max(a.x, b.x);
    const prof = c.profile?.(Math.min(da.time, db.time), Math.max(da.time, db.time));
    const yHi = prof ? c.priceToY(prof.high) : Math.min(a.y, b.y);
    const yLo = prof ? c.priceToY(prof.low) : Math.max(a.y, b.y);
    if (yHi === null || yLo === null) return;
    // The range: faint fill and dashed edges.
    c.ctx.fillStyle = withAlpha(c.style.color, 0.05);
    c.ctx.fillRect(left, yHi, right - left, yLo - yHi);
    stroke(c.ctx, { ...c.style, width: 1, dash: 'dashed' });
    line(c.ctx, { x: left, y: yHi }, { x: left, y: yLo });
    line(c.ctx, { x: right, y: yHi }, { x: right, y: yLo });
    if (!prof) return;
    const o = c.drawing.options;
    const maxWidth = ((right - left) * (o?.profileWidth ?? FRVP_DEFAULTS.width)) / 100;
    for (const r of profileRows(prof, c.priceToY, maxWidth)) {
      c.ctx.fillStyle = withAlpha(c.style.color, r.inValueArea ? 0.55 : 0.2);
      c.ctx.fillRect(left, r.y + 0.5, r.w, Math.max(1, r.h - 1));
    }
    const levelLine = (price: number, name: string, dash: 'solid' | 'dashed', toEdge: boolean) => {
      const y = c.priceToY(price);
      if (y === null) return;
      stroke(c.ctx, {
        color: name === 'POC' ? c.colors.down : c.style.color,
        width: name === 'POC' ? 2 : 1,
        dash,
      });
      const end = toEdge ? c.rect.right : right;
      line(c.ctx, { x: left, y }, { x: end, y });
      if (labelsOn(c)) label(c, `${name} ${c.formatPrice(price)}`, end - 4, y - 8, 'right', false);
    };
    const lv = profileLevels(prof);
    levelLine(lv.vah, 'VAH', 'dashed', false);
    levelLine(lv.val, 'VAL', 'dashed', false);
    levelLine(lv.poc, 'POC', 'solid', !!o?.extendRight);
  },
  hit(h) {
    const [a, b] = h.pts;
    const [da, db] = h.data;
    if (!a || !b || !da || !db) return false;
    const left = Math.min(a.x, b.x) - h.tol;
    const right = Math.max(a.x, b.x) + h.tol;
    if (h.p.x < left || h.p.x > right) return false;
    const prof = h.profile?.(Math.min(da.time, db.time), Math.max(da.time, db.time));
    const yHi = prof ? h.priceToY(prof.high) : Math.min(a.y, b.y);
    const yLo = prof ? h.priceToY(prof.low) : Math.max(a.y, b.y);
    if (yHi === null || yLo === null) return false;
    return h.p.y >= Math.min(yHi, yLo) - h.tol && h.p.y <= Math.max(yHi, yLo) + h.tol;
  },
};
