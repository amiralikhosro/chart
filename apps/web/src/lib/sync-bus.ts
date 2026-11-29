import type { TimeRange } from '@repo/chart-core';

type Events = {
  crosshair: { from: string; time: number | null };
  range: { from: string; range: TimeRange };
};
type Handler<K extends keyof Events> = (e: Events[K]) => void;

const handlers: { [K in keyof Events]: Set<Handler<K>> } = {
  crosshair: new Set(),
  range: new Set(),
};

/** Cross-chart sync messages (crosshair time, visible time range) between ChartViews. */
export const syncBus = {
  emit<K extends keyof Events>(type: K, e: Events[K]) {
    for (const h of handlers[type]) (h as Handler<K>)(e);
  },
  on<K extends keyof Events>(type: K, h: Handler<K>): () => void {
    (handlers[type] as Set<Handler<K>>).add(h);
    return () => (handlers[type] as Set<Handler<K>>).delete(h);
  },
};
