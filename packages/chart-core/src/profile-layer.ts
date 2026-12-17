import type { ChartApi, PaneApi, Primitive } from './engine/types';

export interface ProfileData {
  low: number;
  high: number;
  /** Volume per row, lowest price first. */
  rows: ArrayLike<number>;
  /** Row index (not a price) of the point of control. */
  poc: number;
  /** Inclusive row index range of the value area (not prices). */
  valueAreaLow: number;
  valueAreaHigh: number;
}

export interface ProfileColors {
  inside: string;
  outside: string;
  poc: string;
}

/** Share of the pane width the longest row may take. */
const MAX_WIDTH = 0.28;

/**
 * Visible-range volume profile drawn behind the bars along the right edge. Binning lives
 * in the engine (Rust); this primitive only maps rows to pixels via the price pane.
 */
export class ProfileLayer implements Primitive {
  private data: ProfileData | null = null;
  private colors: ProfileColors;
  private chart: ChartApi | null = null;
  private pane: PaneApi | null = null;

  constructor(colors: ProfileColors) {
    this.colors = colors;
  }

  attached(chart: ChartApi, pane: PaneApi): void {
    this.chart = chart;
    this.pane = pane;
  }

  detached(): void {
    this.chart = null;
    this.pane = null;
  }

  set(data: ProfileData | null, colors?: ProfileColors): void {
    this.data = data;
    if (colors) this.colors = colors;
    this.chart?.requestRedraw();
  }

  setColors(colors: ProfileColors): void {
    this.colors = colors;
    this.chart?.requestRedraw();
  }

  drawBackground(ctx: CanvasRenderingContext2D, width: number): void {
    const pane = this.pane;
    if (!pane) return;
    const d = this.data;
    if (!d || d.rows.length === 0 || d.high <= d.low) return;
    const n = d.rows.length;
    let max = 0;
    for (let i = 0; i < n; i++) max = Math.max(max, d.rows[i]!);
    if (max <= 0) return;
    const step = (d.high - d.low) / n;
    {
      const right = width;
      const maxW = width * MAX_WIDTH;
      for (let i = 0; i < n; i++) {
        const top = pane.priceToY(d.low + (i + 1) * step);
        const bottom = pane.priceToY(d.low + i * step);
        if (top === null || bottom === null) continue;
        const h = Math.max(1, Math.abs(bottom - top) - 1);
        const w = (d.rows[i]! / max) * maxW;
        ctx.fillStyle =
          i === d.poc
            ? this.colors.poc
            : i >= d.valueAreaLow && i <= d.valueAreaHigh
              ? this.colors.inside
              : this.colors.outside;
        ctx.fillRect(right - w, Math.min(top, bottom), w, h);
      }
      const pocY = pane.priceToY(d.low + (d.poc + 0.5) * step);
      if (pocY !== null) {
        ctx.strokeStyle = this.colors.poc;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(0, pocY);
        ctx.lineTo(right, pocY);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }
}
