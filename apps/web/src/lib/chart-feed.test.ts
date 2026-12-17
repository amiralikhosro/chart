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
    dropOldestBars: vi.fn(),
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
    await vi.waitFor(() => expect(chart.setBars).toHaveBeenCalledTimes(2));
    expect(chart.setBars).toHaveBeenLastCalledWith([bar(60), bar(120, 7), bar(180), bar(240)]);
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
  });

  it('merges densified tip bars into a hole left by downtime', async () => {
    vi.useFakeTimers();
    try {
      const { chart, deps, reconnect } = setup([
        page([bar(60), bar(300)]), // hole at 120..240 still on the chart after offline
        page([bar(60), bar(120), bar(180), bar(240), bar(300)]),
      ]);
      const feed = new ChartFeed(chart, deps, 'T', '1m');
      await feed.start();
      reconnect();
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(chart.setBars).toHaveBeenCalledTimes(2));
      expect(chart.setBars.mock.calls[1]![0]).toEqual([
        bar(60),
        bar(120),
        bar(180),
        bar(240),
        bar(300),
      ]);
      feed.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed first load by itself', async () => {
    vi.useFakeTimers();
    const { chart, deps, push } = setup([page([bar(60), bar(120)])]);
    const ok = deps.fetchBars;
    deps.fetchBars = vi.fn(async () => {
      deps.fetchBars = ok;
      throw new Error('503');
    });
    const states: string[] = [];
    const feed = new ChartFeed(chart, deps, 'T', '1m', (s) => states.push(s.status));
    await feed.start();
    push(bar(180, 1));
    push(bar(180, 2));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(states).toEqual(['loading', 'error', 'ready']);
    expect(chart.updateBar).toHaveBeenCalledTimes(1); // one version of the pending bar
    expect(chart.updateBar).toHaveBeenCalledWith(bar(180, 2));
    feed.dispose();
    vi.useRealTimers();
  });

  it('replaces flat candles drawn over lost updates with the real bars', async () => {
    vi.useFakeTimers();
    const { chart, deps, push } = setup([
      page([bar(60), bar(120)]),
      page([bar(120), bar(180, 7), bar(240, 8), bar(300, 1)]),
    ]);
    const feed = new ChartFeed(chart, deps, 'T', '1m');
    await feed.start();
    push(bar(300, 9));
    await vi.advanceTimersByTimeAsync(1_000);
    // The running bar keeps the streamed value: the stored copy is older.
    expect(chart.setBars).toHaveBeenLastCalledWith([
      bar(60),
      bar(120),
      bar(180, 7),
      bar(240, 8),
      bar(300, 9),
    ]);
    feed.dispose();
    vi.useRealTimers();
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

  it('requests a smaller page for 1s and caps retained live bars', async () => {
    const start = 1_000_000;
    const initial = Array.from({ length: 500 }, (_, i) => bar(start + i));
    const { chart, deps } = setup([
      { ticker: 'T', interval: '1s', bars: initial, noMoreData: false },
    ]);
    // push() hard-codes 1m in the update; drive onLive via the subscribe callback path.
    let live = null as ((u: BarUpdate) => void) | null;
    deps.subscribe = (_t, _i, cb) => {
      live = cb;
      return () => {
        live = null;
      };
    };
    const feed = new ChartFeed(chart, deps, 'T', '1s');
    await feed.start();
    expect(deps.fetchBars).toHaveBeenCalledWith(expect.objectContaining({ limit: 500 }));
    for (let i = 0; i < 3_101; i++) {
      live?.({
        op: 'bar',
        ticker: 'T',
        interval: '1s',
        closed: true,
        bar: bar(start + 500 + i),
      });
    }
    expect(chart.dropOldestBars).toHaveBeenCalled();
    const dropped = chart.dropOldestBars.mock.calls.reduce((n, [c]) => n + c, 0);
    expect(dropped).toBeGreaterThanOrEqual(1);
  });

  describe('1s continuity', () => {
    const real = (time: number, close: number): Bar => ({
      time,
      open: close,
      high: close,
      low: close,
      close,
      volume: 4,
    });

    function setup1s(history: Bar[], now: () => number) {
      const { chart, deps } = setup([
        { ticker: 'T', interval: '1s', bars: history, noMoreData: false },
      ]);
      let live = null as ((u: BarUpdate) => void) | null;
      deps.subscribe = (_t, _i, cb) => {
        live = cb;
        return () => (live = null);
      };
      deps.now = now;
      const push = (b: Bar) =>
        live?.({ op: 'bar', ticker: 'T', interval: '1s', closed: true, bar: b });
      return { chart, deps, push };
    }

    it('fills the quiet seconds before a live trade with flat bars', async () => {
      const { chart, deps, push } = setup1s([real(100, 50)], () => 0);
      const feed = new ChartFeed(chart, deps, 'T', '1s');
      await feed.start();
      push(real(104, 52));
      expect(chart.updateBar.mock.calls.map(([b]) => [b.time, b.close, b.volume])).toEqual([
        [101, 50, 0],
        [102, 50, 0],
        [103, 50, 0],
        [104, 52, 4],
      ]);
      feed.dispose();
    });

    it('keeps advancing with flat bars while no trades arrive', async () => {
      vi.useFakeTimers();
      try {
        let nowMs = 101_000;
        const { chart, deps } = setup1s([real(100, 50)], () => nowMs);
        const feed = new ChartFeed(chart, deps, 'T', '1s');
        await feed.start();
        nowMs = 104_500; // wall clock at second 104: fills up to 103 (one-second lag)
        vi.advanceTimersByTime(1000);
        expect(chart.updateBar.mock.calls.map(([b]) => b.time)).toEqual([101, 102, 103]);
        vi.advanceTimersByTime(1000); // nothing new yet at the same wall second
        expect(chart.updateBar).toHaveBeenCalledTimes(3);
        feed.dispose();
        nowMs = 200_000;
        vi.advanceTimersByTime(5000);
        expect(chart.updateBar).toHaveBeenCalledTimes(3); // timer stopped on dispose
      } finally {
        vi.useRealTimers();
      }
    });

    it('shows delayed 1s bars as they are and polls for the next published hour', async () => {
      vi.useFakeTimers();
      try {
        const { chart, deps } = setup1s([real(100, 50)], () => 4_000_000);
        const feed = new ChartFeed(chart, deps, 'DUKASCOPY:BRENT', '1s');
        await feed.start();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(chart.updateBar).not.toHaveBeenCalled(); // no flat bars up to now
        const next = [real(3_700, 51), real(3_702, 52)];
        deps.fetchBars = vi.fn(async () => ({
          ticker: 'T',
          interval: '1s' as const,
          bars: next,
          noMoreData: false,
        }));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(chart.setBars).toHaveBeenLastCalledWith(next);
        feed.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it('appends live spot gold as quoted, without flat bars in between', async () => {
      const { chart, deps, push } = setup1s([real(100, 50)], () => 0);
      const feed = new ChartFeed(chart, deps, 'DUKASCOPY:XAUUSD', '1s');
      await feed.start();
      push(real(104, 52));
      expect(chart.updateBar.mock.calls.map(([b]) => b.time)).toEqual([104]);
      feed.dispose();
    });

    it('leaves the night and weekend of a stock empty', async () => {
      for (const [interval, gap] of [
        ['1m', 17 * 3600],
        ['1D', 3 * 86_400],
      ] as const) {
        const { chart, deps } = setup([page([bar(86_400)])]);
        let live = null as ((u: BarUpdate) => void) | null;
        deps.subscribe = (_t, _i, cb) => {
          live = cb;
          return () => (live = null);
        };
        const feed = new ChartFeed(chart, deps, 'NASDAQ:AAPL', interval);
        await feed.start();
        const next = bar(86_400 + gap);
        live?.({ op: 'bar', ticker: 'NASDAQ:AAPL', interval, closed: false, bar: next });
        expect(chart.updateBar.mock.calls.map(([b]) => b.time)).toEqual([next.time]);
        feed.dispose();
      }
    });

    it('fills quiet 1m slots when live jumps over a downtime hole', async () => {
      const { chart, deps, push } = setup([page([bar(60), bar(120)])]);
      const feed = new ChartFeed(chart, deps, 'T', '1m');
      await feed.start();
      push(bar(360));
      expect(chart.updateBar.mock.calls.map(([b]) => [b.time, b.volume])).toEqual([
        [180, 0],
        [240, 0],
        [300, 0],
        [360, 1],
      ]);
      feed.dispose();
    });
  });
});

describe('after the computer slept', () => {
  const START = Date.UTC(2025, 5, 2, 12) / 1000;
  const real = (time: number): Bar => ({ ...bar(time), volume: 5 });

  /** A server that always has every bar, a wall clock, and a sink that shows what is drawn. */
  function rig(interval: '1s' | '1m', step: number) {
    const s = {
      now: START,
      shown: [] as Bar[],
      live: (_: Bar) => {},
      reconnect: () => {},
      nearStart: () => {},
      delay: 50,
    };
    const sink = {
      setBars: (b: readonly Bar[]) => void (s.shown = [...b]),
      prependBars: (b: readonly Bar[]) => void (s.shown = [...b, ...s.shown]),
      updateBar: (b: Bar) => {
        if (s.shown.at(-1)?.time === b.time) s.shown.pop();
        s.shown.push(b);
      },
      fitContent: () => {},
      dropOldestBars: (n: number) => void (s.shown = s.shown.slice(n)),
      onNearStart: (cb: () => void) => {
        s.nearStart = cb;
        return () => {};
      },
    };
    const deps: FeedDeps = {
      fetchBars: async ({ to, limit }) => {
        const last = Math.floor(((to ?? s.now + step) - 1) / step) * step;
        const n = limit ?? 1000;
        const bars = Array.from({ length: n }, (_, i) => real(last - (n - 1 - i) * step));
        await new Promise((r) => setTimeout(r, s.delay));
        return { ticker: 'T', interval, bars, noMoreData: false };
      },
      subscribe: (ticker, iv, cb) => {
        s.live = (b) => cb({ op: 'bar', ticker, interval: iv, closed: false, bar: b });
        return () => {};
      },
      onReconnect: (cb) => {
        s.reconnect = cb;
        return () => {};
      },
      now: () => s.now * 1000,
    };
    return { s, feed: new ChartFeed(sink, deps, 'BINANCE:BTCUSDT', interval) };
  }

  it.each([
    ['1s', 1, 1800, false],
    ['1m', 60, 12 * 3600, true],
    ['1m', 60, 12 * 3600, false],
    ['1m', 60, 30 * 3600, true],
    ['1m', 60, 10 * 86_400, true],
  ] as const)(
    '%s bars (step %i s) asleep for %i s, live first: %s',
    async (iv, step, gap, first) => {
      vi.useFakeTimers();
      const { s, feed } = rig(iv, step);
      void feed.start();
      await vi.advanceTimersByTimeAsync(100);
      s.now = START + gap; // no timers ran, no messages came
      await vi.advanceTimersByTimeAsync(1000); // the 1s clock ticks before the socket is back
      s.reconnect();
      if (first) s.live(real(s.now));
      await vi.advanceTimersByTimeAsync(120_000);
      const invented = s.shown.filter((b) => b.volume === 0 && b.time < s.now);
      expect(invented).toHaveLength(0);
      expect(s.shown.every((b, i) => i === 0 || b.time - s.shown[i - 1]!.time === step)).toBe(true);
      feed.dispose();
      vi.useRealTimers();
    },
  );

  it('drops an older page that was asked for before the history was replaced', async () => {
    vi.useFakeTimers();
    const { s, feed } = rig('1m', 60);
    void feed.start();
    await vi.advanceTimersByTimeAsync(100);
    s.delay = 5000;
    s.nearStart();
    s.delay = 50;
    s.now = START + 30 * 86_400; // beyond the API's largest page: the history is replaced
    s.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.shown.every((b, i) => i === 0 || b.time - s.shown[i - 1]!.time === 60)).toBe(true);
    feed.dispose();
    vi.useRealTimers();
  });
});
