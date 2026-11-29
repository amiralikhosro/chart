import { describe, expect, it, vi } from 'vitest';
import type { Bar, BarUpdate, BarsResponse } from '@repo/types';
import { ChartFeed, type FeedDeps } from './chart-feed';

const bar = (time: number, close = time): Bar => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: 1,
});

function setup(pages: BarsResponse[]) {
  const chart = {
    setBars: vi.fn(),
    prependBars: vi.fn(),
    updateBar: vi.fn(),
    fitContent: vi.fn(),
    nearStart: null as null | (() => void),
    onNearStart(cb: () => void) {
      this.nearStart = cb;
      return () => {};
    },
  };
  let live: ((u: BarUpdate) => void) | null = null;
  let reconnect: (() => void) | null = null;
  const queue = [...pages];
  const deps: FeedDeps = {
    fetchBars: vi.fn(
      async (): Promise<BarsResponse> =>
        queue.shift() ?? { ticker: 'T', interval: '1m', bars: [], noMoreData: true },
    ),
    subscribe: (_t, _i, cb) => {
      live = cb;
      return () => (live = null);
    },
    onReconnect: (cb) => {
      reconnect = cb;
      return () => (reconnect = null);
    },
  };
  const push = (b: Bar) =>
    live?.({ op: 'bar', ticker: 'T', interval: '1m', closed: false, bar: b });
  return { chart, deps, push, reconnect: () => reconnect?.() };
}

const page = (bars: Bar[], noMoreData = false): BarsResponse => ({
  ticker: 'T',
  interval: '1m',
  bars,
  noMoreData,
});

describe('ChartFeed', () => {
  it('buffers live bars that arrive before history, then applies only newer ones', async () => {
    let release!: (r: BarsResponse) => void;
    const { chart, deps, push } = setup([]);
    deps.fetchBars = vi.fn(() => new Promise<BarsResponse>((r) => (release = r)));
    const feed = new ChartFeed(chart, deps, 'T', '1m');
    const started = feed.start();
    push(bar(50)); // older than history's last bar: dropped
    push(bar(120)); // newer: applied after history
    release(page([bar(60), bar(120, 1)]));
    await started;
    expect(chart.setBars).toHaveBeenCalledWith([bar(60), bar(120, 1)]);
    expect(chart.updateBar).toHaveBeenCalledTimes(1);
    expect(chart.updateBar).toHaveBeenCalledWith(bar(120));
  });

  it('pages history once at a time and stops at noMoreData', async () => {
    const { chart, deps } = setup([page([bar(100), bar(160)]), page([bar(40), bar(100)], true)]);
    const feed = new ChartFeed(chart, deps, 'T', '1m');
    await feed.start();
    await Promise.all([feed.loadOlder(), feed.loadOlder()]); // second call is a no-op
    expect(deps.fetchBars).toHaveBeenCalledTimes(2);
    expect(deps.fetchBars).toHaveBeenLastCalledWith(expect.objectContaining({ to: 100 }));
    expect(chart.prependBars).toHaveBeenCalledWith([bar(40)]); // overlap removed
    await feed.loadOlder();
    expect(deps.fetchBars).toHaveBeenCalledTimes(2);
  });

  it('resyncs missed bars after reconnect', async () => {
    const { chart, deps, reconnect } = setup([
      page([bar(60), bar(120)]),
      page([bar(60), bar(120, 7), bar(180), bar(240)]),
    ]);
    const feed = new ChartFeed(chart, deps, 'T', '1m');
    await feed.start();
    reconnect();
    await vi.waitFor(() => expect(chart.updateBar).toHaveBeenCalledTimes(3));
    expect(chart.updateBar.mock.calls.map(([b]) => b.time)).toEqual([120, 180, 240]);
  });

  it('replaces the history when the gap is longer than one resync page', async () => {
    const { chart, deps, reconnect } = setup([
      page([bar(60), bar(120)]),
      page([bar(6000), bar(6060)]),
    ]);
    const feed = new ChartFeed(chart, deps, 'T', '1m');
    await feed.start();
    reconnect();
    await vi.waitFor(() => expect(chart.setBars).toHaveBeenCalledTimes(2));
    expect(chart.setBars).toHaveBeenLastCalledWith([bar(6000), bar(6060)]);
    expect(chart.updateBar).not.toHaveBeenCalled();
  });

  it('ignores results that land after dispose', async () => {
    let release!: (r: BarsResponse) => void;
    const { chart, deps } = setup([]);
    deps.fetchBars = vi.fn(() => new Promise<BarsResponse>((r) => (release = r)));
    const feed = new ChartFeed(chart, deps, 'T', '1m');
    const started = feed.start();
    feed.dispose();
    release(page([bar(1)]));
    await started;
    expect(chart.setBars).not.toHaveBeenCalled();
  });
});
