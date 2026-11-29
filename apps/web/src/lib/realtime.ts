import { BarUpdate, type Interval } from '@repo/types';

export type RealtimeStatus = 'connecting' | 'open' | 'closed';
type Listener = (update: BarUpdate) => void;

interface SocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: string): void;
  close(): void;
}

export type SocketFactory = (url: string) => SocketLike;

const OPEN = 1;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A well-formed `bar` message (same contract as the `BarUpdate` schema). */
export function isBarUpdate(m: unknown): m is BarUpdate {
  if (typeof m !== 'object' || m === null) return false;
  const u = m as Record<string, unknown>;
  const b = u.bar as Record<string, unknown> | undefined;
  return (
    u.op === 'bar' &&
    typeof u.ticker === 'string' &&
    typeof u.interval === 'string' &&
    typeof u.closed === 'boolean' &&
    typeof b === 'object' &&
    b !== null &&
    Number.isInteger(b.time) &&
    finite(b.open) &&
    finite(b.high) &&
    finite(b.low) &&
    finite(b.close) &&
    finite(b.volume)
  );
}

/**
 * Gateway client: ref-counted topic subscriptions, automatic reconnect with backoff,
 * resubscribe on reconnect, and a `reconnect` signal so feeds can resync bars missed
 * while disconnected (pub/sub is fire-and-forget).
 */
export class Realtime {
  private socket: SocketLike | null = null;
  private readonly topics = new Map<string, Set<Listener>>();
  private readonly reconnectListeners = new Set<() => void>();
  private readonly statusListeners = new Set<(s: RealtimeStatus) => void>();
  private attempt = 0;
  private hasConnected = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  status: RealtimeStatus = 'closed';

  constructor(
    private readonly url: string,
    private readonly factory: SocketFactory = (u) => new WebSocket(u) as unknown as SocketLike,
  ) {}

  subscribe(ticker: string, interval: Interval, listener: Listener): () => void {
    const key = `${ticker}|${interval}`;
    let set = this.topics.get(key);
    if (!set) {
      set = new Set();
      this.topics.set(key, set);
      this.send({ op: 'subscribe', ticker, interval });
    }
    set.add(listener);
    this.ensureConnected();
    return () => {
      const s = this.topics.get(key);
      if (!s) return;
      s.delete(listener);
      if (s.size === 0) {
        this.topics.delete(key);
        this.send({ op: 'unsubscribe', ticker, interval });
      }
    };
  }

  onReconnect(cb: () => void): () => void {
    this.reconnectListeners.add(cb);
    return () => this.reconnectListeners.delete(cb);
  }

  onStatus(cb: (s: RealtimeStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => this.statusListeners.delete(cb);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.pinger) clearInterval(this.pinger);
    this.socket?.close();
    this.socket = null;
  }

  private setStatus(s: RealtimeStatus) {
    this.status = s;
    for (const cb of this.statusListeners) cb(s);
  }

  private send(msg: object) {
    if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(msg));
  }

  private ensureConnected() {
    if (this.socket || this.timer || this.disposed) return;
    this.connect();
  }

  private connect() {
    this.timer = null;
    this.setStatus('connecting');
    const ws = this.factory(this.url);
    this.socket = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.setStatus('open');
      for (const key of this.topics.keys()) {
        const [ticker, interval] = key.split('|');
        ws.send(JSON.stringify({ op: 'subscribe', ticker, interval }));
      }
      this.pinger = setInterval(() => this.send({ op: 'ping' }), 25_000);
      if (this.hasConnected) for (const cb of this.reconnectListeners) cb();
      this.hasConnected = true;
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(ev.data);
      } catch {
        return;
      }
      // Hot path (several updates a second per topic): a cheap shape check for bar
      // messages; zod only for the rest (control messages: hello/subscribed/pong).
      const update = isBarUpdate(parsed) ? parsed : BarUpdate.safeParse(parsed).data;
      if (!update) return;
      const listeners = this.topics.get(`${update.ticker}|${update.interval}`);
      if (listeners) for (const l of listeners) l(update);
    };
    ws.onclose = () => {
      if (this.pinger) clearInterval(this.pinger);
      this.pinger = null;
      this.socket = null;
      this.setStatus('closed');
      if (this.disposed) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.attempt++) * (0.75 + Math.random() * 0.5);
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }
}
