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
/** 1m: a whole UTC day and some, so session averages (VWAP) start at a session's start. */
const PAGE_1M = 1500;
/** Catching up after a reconnect: at least this many bars, at most the API's page limit. */
const RESYNC_PAGE = 500;
const RESYNC_MAX = 5000;
/** Shorter pages for 1s: denser updates, and studies recompute on every live tick coalesced. */
const PAGE_1S = 500;
/** Cap retained 1s bars so scrolling/live doesn't grow the chart without bound. */
const MAX_1S_BARS = 3_600;
/** Delayed 1s bars are not streamed: look for a newly published hour this often. */
const DELAYED_POLL_MS = 60_000;
/** After reconnect, retry history merge while ingest gap-backfill may still be running. */
const RESYNC_RETRIES = [0, 2_000, 5_000, 15_000, 30_000];
/** Waits between tries of a failed first load (the last one repeats). */
const LOAD_RETRIES = [2_000, 5_000, 15_000, 30_000];
/** A live bar that skipped some asks the server at most this often whether they exist. */
const GAP_CHECK_MS = 30_000;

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
  private loadAttempts = 0;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private gapTimer: ReturnType<typeof setTimeout> | null = null;
  private gapCheckedAt = -Infinity;
  /** Time of the running bar as last streamed: newer than the database's copy of it. */
  private liveTime: number | null = null;
  /** Newest bar that came from the server or the stream (not a flat one drawn here). */
  private confirmed = -Infinity;
  /** Where updates started to be missed: everything after it is re-read before it counts. */
  private gapFrom: number | null = null;
  /** Bumped when the history is replaced: an older page asked for before no longer fits. */
  private history = 0;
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
      this.deps.onReconnect(() => void (this.loaded ? this.resync() : this.load())),
      this.chart.onNearStart(() => void this.loadOlder()),
    );
    await this.load();
  }

  private async load(): Promise<void> {
    if (this.loadTimer) clearTimeout(this.loadTimer);
    this.loadTimer = null;
    try {
      const res = await this.deps.fetchBars(this.args());
      if (this.disposed || this.loaded) return;
      // The feed owns its copy; the sink gets the response array untouched.
      this.bars = [...res.bars];
      this.confirmed = res.bars.at(-1)?.time ?? -Infinity;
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
      if (this.disposed || this.loaded) return;
      this.onState({ status: 'error', message: (e as Error).message });
      const wait = LOAD_RETRIES[Math.min(this.loadAttempts++, LOAD_RETRIES.length - 1)]!;
      if (this.loadTimer) clearTimeout(this.loadTimer);
      this.loadTimer = setTimeout(() => void this.load(), wait);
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
    const history = this.history;
    try {
      const res = await this.deps.fetchBars(this.args(first.time));
      if (this.disposed || history !== this.history) return;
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
    this.gapFrom ??= this.confirmed;
    this.liveTime = null; // updates were missed: the database may know better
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
      const res = await this.deps.fetchBars({ ...this.args(), limit: this.resyncLimit() });
      if (this.disposed) return true;
      const lastTime = this.bars.at(-1)?.time ?? -Infinity;
      const first = res.bars[0];
      const gapFrom = this.gapFrom ?? lastTime;
      if (res.bars.length) {
        this.gapFrom = null;
        this.confirmed = Math.max(this.confirmed, res.bars.at(-1)!.time);
      }
      if (first && first.time > gapFrom) {
        // Down longer than one page (a laptop asleep overnight on 1m): appending would
        // leave a hole, so the newest page replaces the history; scrolling back pages in
        // the rest as usual.
        // Bars drawn in between are guesses; streamed ones newer than the page stay.
        const end = res.bars.at(-1)!.time;
        const running = this.bars.at(-1);
        this.bars = [
          ...res.bars.map((b) => (running && b.time === this.liveTime ? running : b)),
          ...this.bars.filter((b) => b.time > end),
        ];
        this.history++;
        this.noMoreData = res.noMoreData;
        this.chart.setBars(this.bars);
        this.emitReady();
        return !this.hasHole();
      }
      // Merge the overlapping tip by time so bars backfill wrote into a previous hole
      // replace sparse slots the chart still holds from the pre-backfill load.
      if (this.mergeTip(res.bars)) {
        this.chart.setBars(this.bars);
        this.emitReady();
      } else {
        for (const b of res.bars) if (b.time >= lastTime) this.apply(b);
      }
      return !this.hasHole();
    } catch {
      return false; // Next retry / reconnect.
    }
  }

  /** Enough bars to reach back over what was missed (within the API's limit). */
  private resyncLimit(): number {
    if (this.gapFrom === null || !this.step) return RESYNC_PAGE;
    const now = (this.deps.now?.() ?? Date.now()) / 1000;
    const missed = Math.ceil((now - this.gapFrom) / this.step) + 10;
    const most = this.interval === '1s' ? MAX_1S_BARS : RESYNC_MAX;
    return Math.min(most, Math.max(RESYNC_PAGE, missed || 0));
  }

  /**
   * Replace/insert every fetched bar into the in-memory series by `time`. Returns true
   * when the series changed (caller should push a full setBars).
   */
  private mergeTip(page: readonly Bar[]): boolean {
    if (page.length === 0 || this.bars.length === 0) return false;
    const running = this.bars.at(-1)!;
    // The stored running bar trails the stream by seconds: ours must not jump back.
    const fetched =
      running.time === this.liveTime
        ? page.map((b) => (b.time === running.time ? running : b))
        : page;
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
    if (this.loadTimer) clearTimeout(this.loadTimer);
    if (this.gapTimer) clearTimeout(this.gapTimer);
    this.abort.abort();
    for (const c of this.cleanups) c();
  }

  private onLive(bar: Bar) {
    if (this.disposed) return;
    if (!this.loaded) {
      // Only the newest version of each bar matters, however long history takes.
      if (this.pending.at(-1)?.time === bar.time) this.pending.pop();
      this.pending.push(bar);
      return;
    }
    if (bar.time >= (this.bars.at(-1)?.time ?? -Infinity)) this.liveTime = bar.time;
    // Skipped bars are asked for (checkGap). Not at 1s, where quiet seconds are the rule, nor
    // for markets that close.
    if (
      this.step !== null &&
      this.interval !== '1s' &&
      bar.time > this.confirmed + this.step &&
      !hasClosingHours(this.ticker)
    )
      this.gapFrom ??= this.confirmed;
    this.confirmed = Math.max(this.confirmed, bar.time);
    this.apply(bar);
  }

  private apply(bar: Bar) {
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
      if (this.interval !== '1s') this.checkGap();
    }
    this.bars.push(bar);
    this.chart.updateBar(bar);
    this.trim1s();
  }

  /**
   * Skipped bars are usually quiet minutes, drawn flat. They can also be updates lost on the
   * way: ask the server once, and real bars replace the flat ones.
   */
  private checkGap() {
    if (this.gapTimer) return;
    const now = this.deps.now?.() ?? Date.now();
    const wait = Math.max(1_000, this.gapCheckedAt + GAP_CHECK_MS - now);
    this.gapTimer = setTimeout(() => {
      this.gapTimer = null;
      this.gapCheckedAt = this.deps.now?.() ?? Date.now();
      void this.resyncOnce();
    }, wait);
  }

  /** Two consecutive bars more than a step apart. Closed sessions are gaps by nature. */
  private hasHole(): boolean {
    const step = this.step;
    if (step == null || hasClosingHours(this.ticker)) return false;
    return this.bars.some((b, i) => i > 0 && b.time - this.bars[i - 1]!.time > step);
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
      limit: this.interval === '1s' ? PAGE_1S : this.interval === '1m' ? PAGE_1M : PAGE,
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

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
