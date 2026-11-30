import { flatBars, type Bar, type BarUpdate, type BarsResponse, type Interval } from '@repo/types';
import type { ChartCore } from '@repo/chart-core';
import type { FetchBarsArgs } from './api';

export interface FeedDeps {
  fetchBars(args: FetchBarsArgs): Promise<BarsResponse>;
  subscribe(ticker: string, interval: Interval, cb: (u: BarUpdate) => void): () => void;
  onReconnect(cb: () => void): () => void;
  /** Wall clock in ms (injectable for tests). */
  now?(): number;
}

export type FeedState =
  | { status: 'loading' }
  | { status: 'ready'; bars: number; noMoreData: boolean }
  | { status: 'error'; message: string };

type Sink = Pick<ChartCore, 'setBars' | 'prependBars' | 'updateBar' | 'fitContent' | 'onNearStart'> & {
  dropOldestBars?(count: number): void;
};

const PAGE = 1000;
/** Shorter pages for 1s: denser updates, and studies recompute on every live tick coalesced. */
const PAGE_1S = 500;
/** Cap retained 1s bars so scrolling/live doesn't grow the chart without bound. */
const MAX_1S_BARS = 3_600;

/**
 * Owns the data lifecycle of one chart for one ticker+interval: initial load, history
 * paging, live updates (buffered until history arrives) and resync after reconnect.
 * Create a new feed when the ticker or interval changes; dispose the old one.
 */
export class ChartFeed {
  private bars: Bar[] = [];
  private pending: Bar[] = [];
  private loaded = false;
  private loadingOlder = false;
  private noMoreData = false;
  private disposed = false;
  private readonly abort = new AbortController();
  private readonly cleanups: (() => void)[] = [];

  constructor(
    private readonly chart: Sink,
    private readonly deps: FeedDeps,
    readonly ticker: string,
    readonly interval: Interval,
    private readonly onState: (s: FeedState) => void = () => {},
  ) {}

  async start(): Promise<void> {
    this.onState({ status: 'loading' });
    this.cleanups.push(
      this.deps.subscribe(this.ticker, this.interval, (u) => this.onLive(u.bar)),
      this.deps.onReconnect(() => void this.resync()),
      this.chart.onNearStart(() => void this.loadOlder()),
    );
    try {
      const res = await this.deps.fetchBars(this.args());
      if (this.disposed) return;
      // The feed owns its copy; the sink gets the response array untouched.
      this.bars = [...res.bars];
      this.noMoreData = res.noMoreData;
      this.chart.setBars(res.bars);
      this.chart.fitContent();
      this.loaded = true;
      if (this.interval === '1s') this.startQuietClock();
      for (const b of this.pending) this.onLive(b);
      this.pending = [];
      this.emitReady();
    } catch (e) {
      if (!this.disposed) this.onState({ status: 'error', message: (e as Error).message });
    }
  }

  async loadOlder(): Promise<void> {
    const first = this.bars[0];
    if (!this.loaded || this.loadingOlder || this.noMoreData || !first || this.disposed) return;
    // 1s history is dense; stop paging once we hold ~1h so studies and the chart stay responsive.
    if (this.interval === '1s' && this.bars.length >= MAX_1S_BARS) {
      this.noMoreData = true;
      this.emitReady();
      return;
    }
    this.loadingOlder = true;
    try {
      const res = await this.deps.fetchBars(this.args(first.time));
      if (this.disposed) return;
      const older = res.bars.filter((b) => b.time < first.time);
      this.noMoreData = res.noMoreData || older.length === 0;
      if (older.length) {
        this.bars = [...older, ...this.bars];
        this.chart.prependBars(older);
      }
      this.emitReady();
    } catch {
      // Paging failures are retried on the next scroll.
    } finally {
      this.loadingOlder = false;
    }
  }

  /** Catch up on bars published while the socket was down. */
  async resync(): Promise<void> {
    if (!this.loaded || this.disposed) return;
    try {
      const res = await this.deps.fetchBars({ ...this.args(), limit: 500 });
      if (this.disposed) return;
      const lastTime = this.bars.at(-1)?.time ?? -Infinity;
      const first = res.bars[0];
      if (first && first.time > lastTime) {
        // Down longer than one page (a laptop asleep overnight on 1m): appending would
        // leave a hole, so the newest page replaces the history; scrolling back pages in
        // the rest as usual.
        this.bars = [...res.bars];
        this.noMoreData = res.noMoreData;
        this.chart.setBars(res.bars);
        this.emitReady();
        return;
      }
      for (const b of res.bars) if (b.time >= lastTime) this.onLive(b);
    } catch {
      // Next reconnect retries.
    }
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    for (const c of this.cleanups) c();
  }

  private onLive(bar: Bar) {
    if (this.disposed) return;
    if (!this.loaded) {
      this.pending.push(bar);
      return;
    }
    const last = this.bars.at(-1);
    if (last && bar.time < last.time) return;
    if (last && bar.time === last.time) {
      this.bars[this.bars.length - 1] = bar;
      this.chart.updateBar(bar);
      return;
    }
    // 1s bars exist only for seconds with a trade: carry the last close across the quiet
    // seconds so the chart stays a continuous series (the history page does the same).
    if (last && this.interval === '1s') this.fillQuiet(last, bar.time);
    this.bars.push(bar);
    this.chart.updateBar(bar);
    this.trim1s();
  }

  /** Append flat bars for every second in `(last.time, end)`; at most one retained window. */
  private fillQuiet(last: Bar, end: number) {
    const start = Math.max(last.time + 1, end - MAX_1S_BARS);
    for (const f of flatBars(last.close, start, end)) {
      this.bars.push(f);
      this.chart.updateBar(f);
    }
  }

  /**
   * Quiet instruments (gold perps trade a handful of times a minute) publish nothing
   * between trades; tick once a second so the chart keeps advancing with flat candles.
   * Trails the clock by one second so a trade of the current second is never preempted.
   */
  private startQuietClock() {
    const id = setInterval(() => this.tick(), 1000);
    this.cleanups.push(() => clearInterval(id));
  }

  private tick() {
    const last = this.bars.at(-1);
    if (!last || this.disposed) return;
    const now = Math.floor((this.deps.now?.() ?? Date.now()) / 1000);
    if (now - 1 <= last.time) return;
    this.fillQuiet(last, now);
    this.trim1s();
  }

  /** Keep ~1h of 1s bars: drop the oldest so the chart and studies don't grow without bound. */
  private trim1s() {
    if (this.interval === '1s' && this.bars.length > MAX_1S_BARS) {
      const drop = this.bars.length - MAX_1S_BARS;
      this.bars = this.bars.slice(drop);
      this.chart.dropOldestBars?.(drop);
      this.noMoreData = false;
    }
  }

  private emitReady() {
    this.onState({ status: 'ready', bars: this.bars.length, noMoreData: this.noMoreData });
  }

  private args(to?: number): FetchBarsArgs {
    return {
      ticker: this.ticker,
      interval: this.interval,
      limit: this.interval === '1s' ? PAGE_1S : PAGE,
      signal: this.abort.signal,
      ...(to !== undefined ? { to } : {}),
    };
  }
}
