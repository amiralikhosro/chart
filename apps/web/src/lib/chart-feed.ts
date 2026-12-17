import {
  flatBars,
  intervalSeconds,
  maxQuietGap,
  type Bar,
  type BarUpdate,
  type BarsResponse,
  type Interval,
} from '@repo/types';
import type { ChartCore } from '@repo/chart-core';
import type { FetchBarsArgs } from './api';
import { delayedSeconds, hasClosingHours } from './intervals';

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

type Sink = Pick<
  ChartCore,
  'setBars' | 'prependBars' | 'updateBar' | 'fitContent' | 'onNearStart'
> & {
  dropOldestBars?(count: number): void;
};

const PAGE = 1000;
/** Shorter pages for 1s: denser updates, and studies recompute on every live tick coalesced. */
const PAGE_1S = 500;
/** Cap retained 1s bars so scrolling/live doesn't grow the chart without bound. */
const MAX_1S_BARS = 3_600;
/** Delayed 1s bars are not streamed: look for a newly published hour this often. */
const DELAYED_POLL_MS = 60_000;
/** After reconnect, retry history merge while ingest gap-backfill may still be running. */
const RESYNC_RETRIES = [0, 2_000, 5_000, 15_000, 30_000];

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
  private resyncGen = 0;
  private readonly abort = new AbortController();
  private readonly cleanups: (() => void)[] = [];
  private readonly step: number | null;

  constructor(
    private readonly chart: Sink,
    private readonly deps: FeedDeps,
    readonly ticker: string,
    readonly interval: Interval,
    private readonly onState: (s: FeedState) => void = () => {},
  ) {
    this.step = intervalSeconds(interval);
  }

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
      if (this.step === 1) {
        // Markets that close: no flat bars up to now.
        if (delayedSeconds(this.ticker)) this.startDelayedPoll();
        else if (!hasClosingHours(this.ticker)) this.startQuietClock();
      }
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

  /**
   * Catch up on bars published while the socket was down. Retries with backoff so a
   * resync that races ingest's gap backfill still picks up the filled middle once the
   * DB is contiguous again — merging by time, never leaving a stale hole on screen.
   */
  async resync(): Promise<void> {
    if (!this.loaded || this.disposed) return;
    const gen = ++this.resyncGen;
    for (let i = 0; i < RESYNC_RETRIES.length; i++) {
      const wait = RESYNC_RETRIES[i]!;
      if (wait > 0) await sleep(wait);
      if (this.disposed || gen !== this.resyncGen) return;
      const ok = await this.resyncOnce();
      if (ok || this.disposed || gen !== this.resyncGen) return;
    }
  }

  private async resyncOnce(): Promise<boolean> {
    try {
      const res = await this.deps.fetchBars({ ...this.args(), limit: 500 });
      if (this.disposed) return true;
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
        return !hasHole(this.bars, this.step);
      }
      // Merge the overlapping tip by time so bars backfill wrote into a previous hole
      // replace sparse slots the chart still holds from the pre-backfill load.
      if (this.mergeTip(res.bars)) {
        this.chart.setBars(this.bars);
        this.emitReady();
      } else {
        for (const b of res.bars) if (b.time >= lastTime) this.onLive(b);
      }
      return !hasHole(this.bars, this.step);
    } catch {
      return false; // Next retry / reconnect.
    }
  }

  /**
   * Replace/insert every fetched bar into the in-memory series by `time`. Returns true
   * when the series changed (caller should push a full setBars).
   */
  private mergeTip(fetched: readonly Bar[]): boolean {
    if (fetched.length === 0 || this.bars.length === 0) return false;
    const from = fetched[0]!.time;
    const tipEnd = fetched.at(-1)!.time;
    // Server tip replaces the overlapping window (densified after backfill); keep older
    // history and any live bars newer than the page.
    const merged = [
      ...this.bars.filter((b) => b.time < from),
      ...fetched,
      ...this.bars.filter((b) => b.time > tipEnd),
    ];
    if (merged.length === this.bars.length && merged.every((b, i) => sameBar(b, this.bars[i]!))) {
      return false;
    }
    this.bars = merged;
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.resyncGen++;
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
    // Carry the last close across quiet slots so a sparse live tip never opens a hole
    // the history page would have densified (1s trade-built; 1m+ after downtime catch-up).
    // Markets that close overnight have no bars to carry there.
    const sparse = hasClosingHours(this.ticker);
    if (last && !sparse && this.step != null && this.step > 0 && bar.time > last.time + this.step) {
      this.fillQuiet(last, bar.time);
    }
    this.bars.push(bar);
    this.chart.updateBar(bar);
    this.trim1s();
  }

  /** Append flat bars for every step in `(last.time, end)`; at most one retained 1s window. */
  private fillQuiet(last: Bar, end: number) {
    const step = this.step ?? 1;
    const start = last.time + step;
    // Nothing for days is missing data, not a quiet market.
    if (this.interval !== '1s' && end - start > maxQuietGap(step)) return;
    const from = this.interval === '1s' ? Math.max(start, end - MAX_1S_BARS * step) : start;
    for (const f of flatBars(last.close, from, end, step)) {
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

  private startDelayedPoll() {
    const id = setInterval(() => void this.resyncOnce(), DELAYED_POLL_MS);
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

function sameBar(a: Bar, b: Bar | undefined): boolean {
  return (
    !!b &&
    a.time === b.time &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.volume === b.volume
  );
}

/** True when two consecutive bars are more than one step apart (a hole still on screen). */
function hasHole(bars: readonly Bar[], step: number | null): boolean {
  if (step == null || bars.length < 2) return false;
  for (let i = 1; i < bars.length; i++) {
    if (bars[i]!.time - bars[i - 1]!.time > step) return true;
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
