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
 * Time left until the current bar closes, shown as a second line inside the last-price tag
 * on the price axis. Ticks every second while shown.
 */
export class Countdown {
  private closeOf: ((barTime: number) => number) | null = null;
  private lastTime: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly redraw: () => void) {}

  /** `closeOf(barOpenTime)` → when that bar closes (UNIX s); null hides the countdown. */
  setCloseTime(closeOf: ((barTime: number) => number) | null): void {
    this.closeOf = closeOf;
    if (closeOf && !this.timer) this.timer = setInterval(this.redraw, 1000);
    if (!closeOf) this.stop();
    this.redraw();
  }

  setLastTime(time: number | null): void {
    this.lastTime = time;
  }

  /** The tag's second line now, or null (hidden, or the bar should have closed already). */
  text(): string | null {
    if (!this.closeOf || this.lastTime === null) return null;
    const left = this.closeOf(this.lastTime) - Date.now() / 1000;
    return left > 0 ? formatCountdown(left) : null;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
