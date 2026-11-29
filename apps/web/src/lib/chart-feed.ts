import type { Bar, BarUpdate, BarsResponse, Interval } from '@repo/types';
import type { ChartCore } from '@repo/chart-core';
import type { FetchBarsArgs } from './api';

export interface FeedDeps {
  fetchBars(args: FetchBarsArgs): Promise<BarsResponse>;
  subscribe(ticker: string, interval: Interval, cb: (u: BarUpdate) => void): () => void;
  onReconnect(cb: () => void): () => void;
}

export type FeedState =
  | { status: 'loading' }
  | { status: 'ready'; bars: number; noMoreData: boolean }
  | { status: 'error'; message: string };

type Sink = Pick<ChartCore, 'setBars' | 'prependBars' | 'updateBar' | 'fitContent' | 'onNearStart'>;

const PAGE = 1000;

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
    if (last && bar.time === last.time) this.bars[this.bars.length - 1] = bar;
    else this.bars.push(bar);
    this.chart.updateBar(bar);
  }

  private emitReady() {
    this.onState({ status: 'ready', bars: this.bars.length, noMoreData: this.noMoreData });
  }

  private args(to?: number): FetchBarsArgs {
    return {
      ticker: this.ticker,
      interval: this.interval,
      limit: PAGE,
      signal: this.abort.signal,
      ...(to !== undefined ? { to } : {}),
    };
  }
}
