import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  PrimitivePaneViewZOrder,
} from 'lightweight-charts';
import { PluginBase } from '@tradingview/lwc-toolkit/plugin-base';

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
 * in the engine (Rust); this primitive only maps rows to pixels via the price series.
 */
export class ProfileLayer extends PluginBase {
  private data: ProfileData | null = null;
  private colors: ProfileColors;
  private readonly views: IPrimitivePaneView[];

  constructor(colors: ProfileColors) {
    super();
    this.colors = colors;
    const renderer: IPrimitivePaneRenderer = {
      draw: () => {},
      drawBackground: (t) => this.draw(t),
    };
    this.views = [{ zOrder: (): PrimitivePaneViewZOrder => 'bottom', renderer: () => renderer }];
  }

  set(data: ProfileData | null, colors?: ProfileColors): void {
    this.data = data;
    if (colors) this.colors = colors;
    try {
      this.requestUpdate();
    } catch {
      // not attached yet
    }
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {}

  private draw(target: CanvasRenderingTarget2D): void {
    const d = this.data;
    if (!d || d.rows.length === 0 || d.high <= d.low) return;
    const n = d.rows.length;
    let max = 0;
    for (let i = 0; i < n; i++) max = Math.max(max, d.rows[i]!);
    if (max <= 0) return;
    const step = (d.high - d.low) / n;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const right = mediaSize.width;
      const maxW = mediaSize.width * MAX_WIDTH;
      for (let i = 0; i < n; i++) {
        const top = this.series.priceToCoordinate(d.low + (i + 1) * step);
        const bottom = this.series.priceToCoordinate(d.low + i * step);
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
      const pocY = this.series.priceToCoordinate(d.low + (d.poc + 0.5) * step);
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
    });
  }
}
