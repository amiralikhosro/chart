import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  AutoscaleInfo,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  Logical,
  PrimitivePaneViewZOrder,
} from 'lightweight-charts';
import { PluginBase } from '@tradingview/lwc-toolkit/plugin-base';
import { clipLine, type Px } from './drawings/geometry';
import type { ScriptDrawings } from './types';

const EMPTY: ScriptDrawings = { lines: [], labels: [], boxes: [] };

/**
 * Lines, labels and boxes a script drew, on the series it is attached to (the study's
 * first plot, or a transparent anchor series for drawing-only scripts). `timeToX` comes from
 * the chart's drawing layer so script objects line up with user drawings and with bars.
 */
export class ScriptDrawingsLayer extends PluginBase {
  private data: ScriptDrawings = EMPTY;
  private readonly views: IPrimitivePaneView[];

  constructor(
    private readonly timeToX: (time: number) => number | null,
    private labelText: string,
  ) {
    super();
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.draw(t) };
    this.views = [{ zOrder: (): PrimitivePaneViewZOrder => 'top', renderer: () => renderer }];
  }

  set(data: ScriptDrawings | undefined, labelText: string): void {
    this.data = data ?? EMPTY;
    this.labelText = labelText;
    try {
      this.requestUpdate();
    } catch {
      // Not attached yet.
    }
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {}

  /** Keeps drawn prices in view, so a drawing-only script scales its pane. */
  autoscaleInfo(start: Logical, end: Logical): AutoscaleInfo | null {
    const { lines, labels, boxes } = this.data;
    if (!lines.length && !labels.length && !boxes.length) return null;
    const left = this.chart.timeScale().logicalToCoordinate(start);
    const right = this.chart.timeScale().logicalToCoordinate(end);
    const inView = (t1: number, t2 = t1) => {
      const a = this.timeToX(t1);
      const b = this.timeToX(t2);
      if (a === null || b === null || left === null || right === null) return true;
      return Math.max(a, b) >= left && Math.min(a, b) <= right;
    };
    let lo = Infinity;
    let hi = -Infinity;
    const take = (...ps: number[]) => {
      for (const p of ps) {
        lo = Math.min(lo, p);
        hi = Math.max(hi, p);
      }
    };
    for (const l of lines) if (inView(l.t1, l.t2)) take(l.p1, l.p2);
    for (const l of labels) if (inView(l.t)) take(l.p);
    for (const b of boxes)
      if ((b.span ?? 'price') === 'price' && inView(b.t1, b.t2)) take(b.top, b.bottom);
    return Number.isFinite(lo) ? { priceRange: { minValue: lo, maxValue: hi } } : null;
  }

  private draw(target: CanvasRenderingTarget2D): void {
    const { lines, labels, boxes } = this.data;
    if (!lines.length && !labels.length && !boxes.length) return;
    const series = this.series;
    const width = this.chart.timeScale().width();
    const height = series.getPane().getHeight();
    const rect = { left: 0, top: 0, right: width, bottom: height };
    const fmt = series.priceFormatter();
    const pt = (t: number, p: number): Px | null => {
      const x = this.timeToX(t);
      const y = series.priceToCoordinate(p);
      return x === null || y === null ? null : { x, y };
    };

    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.save();
      const STRIP = 5;
      for (const b of boxes) {
        const span = b.span ?? 'price';
        const x1 = this.timeToX(b.t1);
        const x2 = this.timeToX(b.t2);
        if (x1 === null || x2 === null) continue;
        let y1: number | null;
        let y2: number | null;
        if (span === 'pane') {
          y1 = 0;
          y2 = height;
        } else if (span === 'strip') {
          y2 = height - 2 - (b.row ?? 0) * (STRIP + 2);
          y1 = y2 - STRIP;
        } else {
          y1 = series.priceToCoordinate(b.top);
          y2 = series.priceToCoordinate(b.bottom);
        }
        if (y1 === null || y2 === null) continue;
        const left = Math.min(x1, x2);
        const top = Math.min(y1, y2);
        const w = Math.max(1, Math.abs(x2 - x1));
        const h = Math.abs(y2 - y1);
        ctx.fillStyle = b.color;
        ctx.fillRect(left, top, w, h);
        if (b.border) {
          ctx.strokeStyle = b.border;
          ctx.lineWidth = 1;
          ctx.setLineDash([]);
          ctx.strokeRect(left + 0.5, top + 0.5, w - 1, h - 1);
        }
      }
      for (const l of lines) {
        const a = pt(l.t1, l.p1);
        const b = pt(l.t2, l.p2);
        if (!a || !b) continue;
        const seg =
          a.x === b.x && a.y === b.y
            ? null
            : clipLine(a, b, rect, l.extend === 'both', l.extend !== 'none');
        if (!seg) continue;
        ctx.strokeStyle = l.color;
        ctx.lineWidth = l.width;
        const w = l.width;
        ctx.setLineDash(
          l.style === 'dashed' ? [4 * w, 3 * w] : l.style === 'dotted' ? [w, 2 * w] : [],
        );
        ctx.beginPath();
        ctx.moveTo(seg[0].x, seg[0].y);
        ctx.lineTo(seg[1].x, seg[1].y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      // Newest first, and a label that would overlap one already drawn is skipped: dense
      // pivots/patterns at a wide zoom stay readable instead of piling up.
      const placed: { l: number; r: number; t: number; b: number }[] = [];
      for (let i = labels.length - 1; i >= 0; i--) {
        const l = labels[i]!;
        const a = pt(l.t, l.p);
        if (!a || a.x < -100 || a.x > width + 100) continue;
        const text = l.text.replaceAll('{}', fmt.format(l.p));
        const w = ctx.measureText(text).width + 10;
        const h = 18;
        // A pointer from the box to the point (none when centred on it).
        const dir = l.position === 'above' ? -1 : l.position === 'below' ? 1 : 0;
        const cy = a.y + dir * (h / 2 + 6);
        // Keep the box inside the pane; the pointer still marks the exact point.
        const left = Math.min(Math.max(a.x - w / 2, 2), width - w - 2);
        const box = { l: left - 2, r: left + w + 2, t: cy - h / 2 - 1, b: cy + h / 2 + 1 };
        if (placed.some((p) => p.l < box.r && box.l < p.r && p.t < box.b && box.t < p.b)) continue;
        placed.push(box);
        ctx.fillStyle = l.color;
        ctx.beginPath();
        ctx.roundRect(left, cy - h / 2, w, h, 3);
        ctx.fill();
        if (dir !== 0) {
          ctx.beginPath();
          ctx.moveTo(a.x - 4, cy - (dir * h) / 2);
          ctx.lineTo(a.x + 4, cy - (dir * h) / 2);
          ctx.lineTo(a.x, a.y);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = this.labelText;
        ctx.fillText(text, left + w / 2, cy);
      }
      ctx.restore();
    });
  }
}
