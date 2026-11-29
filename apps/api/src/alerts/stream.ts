import type { Redis } from 'ioredis';

export type AlertListener = (payload: string) => void;

/** Fan-out of `alerts:user:{id}` Redis messages to the SSE connections of that user. */
export interface AlertStream {
  subscribe(userId: string, listener: AlertListener): () => void;
}

export function createAlertStream(subscriber: Redis): AlertStream {
  const listeners = new Map<string, Set<AlertListener>>();
  void subscriber.psubscribe('alerts:user:*');
  subscriber.on('pmessage', (_pattern, channel: string, payload: string) => {
    const userId = channel.slice('alerts:user:'.length);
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
