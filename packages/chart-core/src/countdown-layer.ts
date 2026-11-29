import type { ISeriesPrimitiveAxisView } from 'lightweight-charts';
import { PluginBase } from '@tradingview/lwc-toolkit/plugin-base';

/** "0:42", "12:05", "3:12:05", "4d 03:12". */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  if (d > 0) return `${d}d ${two(h)}:${two(m)}`;
  if (h > 0) return `${h}:${two(m)}:${two(sec)}`;
  return `${m}:${two(sec)}`;
}

/**
 * Time left until the current bar closes, as a price-axis label at the last price (the
 * chart nudges it under the last-price label). Ticks every second while shown.
 */
export class CountdownLayer extends PluginBase {
  private closeOf: ((barTime: number) => number) | null = null;
  private last: { time: number; price: number; up: boolean } | null = null;
  private colors = { up: '#26a69a', down: '#ef5350', text: '#ffffff' };
  private timer: ReturnType<typeof setInterval> | null = null;
  private views: ISeriesPrimitiveAxisView[] = [];

  /** `closeOf(barOpenTime)` → when that bar closes (UNIX s); null hides the countdown. */
  setCloseTime(closeOf: ((barTime: number) => number) | null): void {
    this.closeOf = closeOf;
    if (closeOf && !this.timer) this.timer = setInterval(() => this.refresh(), 1000);
    if (!closeOf && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.refresh();
  }

  setLast(last: { time: number; price: number; up: boolean } | null): void {
    this.last = last;
  }

  setColors(colors: { up: string; down: string; text: string }): void {
    this.colors = colors;
  }

  override detached(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    super.detached();
  }

  updateAllViews(): void {
    this.views = [];
    const last = this.last;
    if (!this.closeOf || !last) return;
    const left = this.closeOf(last.time) - Date.now() / 1000;
    // A bar that should have closed already (no newer bar yet): nothing meaningful to show.
    if (!(left > 0)) return;
    let y: number | null;
    try {
      y = this.series.priceToCoordinate(last.price);
    } catch {
      return; // not attached yet
    }
    if (y === null) return;
    const coord = y;
    const text = formatCountdown(left);
    const back = last.up ? this.colors.up : this.colors.down;
    this.views = [
      {
        coordinate: () => coord,
        text: () => text,
        textColor: () => this.colors.text,
        backColor: () => back,
      },
    ];
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.views;
  }

  private refresh(): void {
    try {
      this.requestUpdate();
    } catch {
      // not attached yet
    }
  }
}
