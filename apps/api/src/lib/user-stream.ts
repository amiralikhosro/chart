import type { ServerResponse } from 'node:http';
import type { Redis } from 'ioredis';
import type { FastifyReply, FastifyRequest } from 'fastify';

export type UserListener = (payload: string) => void;

/** Fan-out of `{prefix}{userId}` Redis messages to that user's SSE connections. */
export interface UserStream {
  subscribe(userId: string, listener: UserListener): () => void;
}

export function createUserStream(subscriber: Redis, prefix: string): UserStream {
  const listeners = new Map<string, Set<UserListener>>();
  void subscriber.psubscribe(`${prefix}*`);
  subscriber.on('pmessage', (_pattern, channel: string, payload: string) => {
    if (!channel.startsWith(prefix)) return;
    const userId = channel.slice(prefix.length);
    for (const l of listeners.get(userId) ?? []) l(payload);
  });
  return {
    subscribe(userId, listener) {
      let set = listeners.get(userId);
      if (!set) listeners.set(userId, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(userId);
      };
    },
  };
}

const HEARTBEAT_MS = 25_000;
/** Open event streams per user and kind: a few tabs/devices, not thousands of sockets. */
export const MAX_STREAMS_PER_USER = 6;
const open = new Map<string, number>();
const responses = new Set<ServerResponse>();

/** Ends every event stream (shutdown); browsers reconnect by themselves. */
export function closeUserEvents(done: () => void) {
  for (const r of responses) r.end();
  done();
}

/**
 * Serves a server-sent event stream of `event` messages for one user. The response is
 * hijacked (raw stream), so CORS headers are written here rather than by the plugin.
 */
export function serveUserEvents(
  req: FastifyRequest,
  reply: FastifyReply,
  opts: { stream: UserStream; userId: string; event: string; webOrigin: string | string[] },
) {
  const key = `${opts.event}:${opts.userId}`;
  const n = open.get(key) ?? 0;
  if (n >= MAX_STREAMS_PER_USER) {
    return reply
      .code(429)
      .header('retry-after', '30')
      .send({ error: 'too_many_streams', message: 'Too many open event streams' });
  }
  const allowed = Array.isArray(opts.webOrigin) ? opts.webOrigin : [opts.webOrigin];
  const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const allowOrigin = reqOrigin && allowed.includes(reqOrigin) ? reqOrigin : (allowed[0] ?? '');
  reply.hijack();
  // Gone while the session was looked up: 'close' already fired, so nothing would ever give
  // this slot back.
  if (reply.raw.destroyed || req.raw.socket.destroyed) return;
  open.set(key, n + 1);
  responses.add(reply.raw);
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'access-control-allow-origin': allowOrigin,
    'access-control-allow-credentials': 'true',
    'x-accel-buffering': 'no',
  });
  reply.raw.write('retry: 5000\n\n');
  const off = opts.stream.subscribe(opts.userId, (payload) => {
    reply.raw.write(`event: ${opts.event}\ndata: ${payload.replace(/\n/g, '')}\n\n`);
  });
  const beat = setInterval(() => reply.raw.write(': keep-alive\n\n'), HEARTBEAT_MS);
  reply.raw.once('close', () => {
    responses.delete(reply.raw);
    clearInterval(beat);
    off();
    const left = (open.get(key) ?? 1) - 1;
    if (left > 0) open.set(key, left);
    else open.delete(key);
  });
}
