import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Realtime } from './realtime';

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({});
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const update = (ticker: string, close: number) => ({
  op: 'bar',
  ticker,
  interval: '1m',
  closed: false,
  bar: { time: 60, open: 1, high: 1, low: 1, close, volume: 1 },
});

describe('Realtime', () => {
  beforeEach(() => {
    FakeSocket.all = [];
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const make = () => new Realtime('ws://x', () => new FakeSocket());

  it('subscribes on open and routes updates to matching listeners', () => {
    const rt = make();
    const btc = vi.fn();
    const eth = vi.fn();
    rt.subscribe('A:BTC', '1m', btc);
    rt.subscribe('A:ETH', '1m', eth);
    const ws = FakeSocket.all[0]!;
    ws.open();
    expect(ws.sent).toEqual([
      { op: 'subscribe', ticker: 'A:BTC', interval: '1m' },
      { op: 'subscribe', ticker: 'A:ETH', interval: '1m' },
    ]);
    ws.receive(update('A:BTC', 5));
    ws.receive({ op: 'hello', version: '0' });
    expect(btc).toHaveBeenCalledTimes(1);
    expect(eth).not.toHaveBeenCalled();
  });

  it('ref-counts topics and unsubscribes when the last listener leaves', () => {
    const rt = make();
    const a = rt.subscribe('A:BTC', '1m', () => {});
    const b = rt.subscribe('A:BTC', '1m', () => {});
    const ws = FakeSocket.all[0]!;
    ws.open();
    a();
    expect(ws.sent).toHaveLength(1);
    b();
    expect(ws.sent.at(-1)).toEqual({ op: 'unsubscribe', ticker: 'A:BTC', interval: '1m' });
  });

  it('replaces a socket that stops answering', () => {
    const rt = make();
    const onReconnect = vi.fn();
    rt.onReconnect(onReconnect);
    rt.subscribe('A:BTC', '1m', () => {});
    const ws = FakeSocket.all[0]!;
    ws.open();
    vi.advanceTimersByTime(25_000);
    expect(ws.sent.at(-1)).toEqual({ op: 'ping' });
    ws.receive({ op: 'pong' });
    vi.advanceTimersByTime(25_000); // asked again, and this time nothing comes back
    expect(rt.status).toBe('open');
    vi.advanceTimersByTime(10_000);
    expect(rt.status).toBe('closed');
    vi.advanceTimersByTime(2_000);
    FakeSocket.all[1]!.open();
    expect(onReconnect).toHaveBeenCalledTimes(1);
    rt.dispose();
  });

  it('signals missed updates when the first connection needed retries or the gateway says so', () => {
    const rt = make();
    const missed = vi.fn();
    rt.onReconnect(missed);
    rt.subscribe('A:BTC', '1m', () => {});
    FakeSocket.all[0]!.close();
    vi.advanceTimersByTime(2_000);
    FakeSocket.all[1]!.open();
    expect(missed).toHaveBeenCalledTimes(1);
    FakeSocket.all[1]!.receive({ op: 'resync' });
    vi.advanceTimersByTime(5_000);
    expect(missed).toHaveBeenCalledTimes(2);
    rt.dispose();
  });

  it('reconnects with backoff, resubscribes, and signals reconnect', () => {
    const rt = make();
    const onReconnect = vi.fn();
    rt.onReconnect(onReconnect);
    rt.subscribe('A:BTC', '1m', () => {});
    FakeSocket.all[0]!.open();
    FakeSocket.all[0]!.close();
    expect(rt.status).toBe('closed');
    vi.advanceTimersByTime(2000);
    const ws2 = FakeSocket.all[1]!;
    ws2.open();
    expect(ws2.sent).toEqual([{ op: 'subscribe', ticker: 'A:BTC', interval: '1m' }]);
    expect(onReconnect).toHaveBeenCalledTimes(1);
    rt.dispose();
  });
});

describe('isBarUpdate (hot-path check)', () => {
  it('accepts well-formed bar messages and rejects the rest', async () => {
    const { isBarUpdate } = await import('./realtime');
    const bar = { time: 60, open: 1, high: 2, low: 0.5, close: 1.5, volume: 3 };
    expect(isBarUpdate({ op: 'bar', ticker: 'X:Y', interval: '1m', closed: false, bar })).toBe(
      true,
    );
    expect(isBarUpdate({ op: 'subscribed', ticker: 'X:Y', interval: '1m' })).toBe(false);
    expect(
      isBarUpdate({
        op: 'bar',
        ticker: 'X:Y',
        interval: '1m',
        closed: false,
        bar: { ...bar, close: 'x' },
      }),
    ).toBe(false);
    expect(
      isBarUpdate({
        op: 'bar',
        ticker: 'X:Y',
        interval: '1m',
        closed: false,
        bar: { ...bar, time: 1.5 },
      }),
    ).toBe(false);
    expect(isBarUpdate(null)).toBe(false);
  });
});
