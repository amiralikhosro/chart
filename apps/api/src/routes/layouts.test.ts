import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { Layout, LayoutState } from '@repo/types';
import { buildApp } from '../app';
import { MAX_LAYOUTS_PER_USER, type LayoutRepo } from '../layouts/repo';

const ok = async () => undefined;
/** A v1 (single-chart) layout as an older client sends it; the API upgrades it to v2. */
const state: z.input<typeof LayoutState> = {
  ticker: 'BINANCE:BTCUSDT',
  interval: '1h',
  seriesKind: 'candles',
  watchlist: ['BINANCE:BTCUSDT'],
  studies: [{ uid: 'volume', type: 'volume', params: {} }],
  drawings: {},
  drawingStyle: { color: '#fff', width: 2, dash: 'solid' },
  magnet: false,
};

/** In-memory repo with the same contract as the Drizzle one. */
function memoryRepo(): LayoutRepo {
  const rows = new Map<string, Layout & { userId: string }>();
  let n = 0;
  const strip = ({ userId: _u, ...l }: Layout & { userId: string }): Layout => l;
  const mine = (userId: string, id: string) => {
    const r = rows.get(id);
    return r && r.userId === userId ? r : undefined;
  };
  const repo: LayoutRepo = {
    list: async (userId) =>
      [...rows.values()]
        .filter((r) => r.userId === userId)
        .map(({ id, name, version, updatedAt }) => ({ id, name, version, updatedAt })),
    get: async (u, id) => {
      const r = mine(u, id);
      return r ? strip(r) : null;
    },
    create: async (userId, name, s) => {
      if ([...rows.values()].filter((r) => r.userId === userId).length >= MAX_LAYOUTS_PER_USER)
        return null;
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
      const row = { id, userId, name, state: s, version: 1, updatedAt: new Date().toISOString() };
      rows.set(id, row);
      return strip(row);
    },
    update: async (u, id, patch) => {
      const r = mine(u, id);
      if (!r) return null;
      if (r.version !== patch.version) return { conflict: strip(r) };
      Object.assign(r, {
        ...(patch.name ? { name: patch.name } : {}),
        ...(patch.state ? { state: patch.state } : {}),
      });
      r.version += 1;
      return { ok: strip(r) };
    },
    remove: async (u, id) => (mine(u, id) ? rows.delete(id) : false),
    bootstrap: async (u, name, s) => {
      const has = [...rows.values()].some((r) => r.userId === u);
      if (!has) await repo.create(u, name, s);
      return { created: !has, layouts: await repo.list(u) };
    },
  };
  return repo;
}

async function setup(user: string | null = 'alice') {
  let current = user;
  const app = await buildApp({
    webOrigin: 'http://localhost:3000',
    probes: { db: ok, redis: ok },
    layouts: { repo: memoryRepo(), getUserId: async () => current },
  });
  return { app, as: (u: string | null) => (current = u) };
}

describe('layout routes', () => {
  it('requires a session', async () => {
    const { app } = await setup(null);
    expect((await app.inject('/v1/layouts')).statusCode).toBe(401);
  });

  it('creates, reads, updates with optimistic concurrency, deletes', async () => {
    const { app } = await setup();
    const created = await app.inject({
      method: 'POST',
      url: '/v1/layouts',
      payload: { name: 'Main', state },
    });
    expect(created.statusCode).toBe(201);
    const { id, version } = created.json();

    const put = await app.inject({
      method: 'PUT',
      url: `/v1/layouts/${id}`,
      payload: { version, state: { ...state, interval: '4h' } },
    });
    expect(put.statusCode).toBe(200);
    // v1 input is upgraded to v2 on the way in.
    expect(put.json()).toMatchObject({
      version: 2,
      state: { version: 2, charts: [{ interval: '4h' }] },
    });

    // A second writer still on version 1 gets the server copy back.
    const stale = await app.inject({
      method: 'PUT',
      url: `/v1/layouts/${id}`,
      payload: { version: 1, name: 'X' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().current).toMatchObject({ version: 2, name: 'Main' });

    expect((await app.inject({ method: 'DELETE', url: `/v1/layouts/${id}` })).statusCode).toBe(204);
    expect((await app.inject(`/v1/layouts/${id}`)).statusCode).toBe(404);
  });

  it("never exposes another user's layout", async () => {
    const { app, as } = await setup('alice');
    const { id } = (
      await app.inject({ method: 'POST', url: '/v1/layouts', payload: { name: 'A', state } })
    ).json();
    as('bob');
    expect((await app.inject(`/v1/layouts/${id}`)).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/v1/layouts/${id}` })).statusCode).toBe(404);
    expect((await app.inject('/v1/layouts')).json().layouts).toEqual([]);
  });

  it('validates payloads and ids', async () => {
    const { app } = await setup();
    const badState = await app.inject({
      method: 'POST',
      url: '/v1/layouts',
      payload: { name: 'x', state: { ...state, interval: '7m' } },
    });
    expect(badState.statusCode).toBe(400);
    expect((await app.inject('/v1/layouts/not-a-uuid')).statusCode).toBe(404);
  });

  it('caps layouts per user', async () => {
    const { app } = await setup();
    for (let i = 0; i < MAX_LAYOUTS_PER_USER; i++) {
      await app.inject({ method: 'POST', url: '/v1/layouts', payload: { name: `L${i}`, state } });
    }
    const over = await app.inject({
      method: 'POST',
      url: '/v1/layouts',
      payload: { name: 'one more', state },
    });
    expect(over.statusCode).toBe(409);
    expect(over.json().error).toBe('limit');
  });

  it('bootstraps only once', async () => {
    const { app } = await setup();
    const first = await app.inject({
      method: 'POST',
      url: '/v1/layouts/bootstrap',
      payload: { name: 'L', state },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/v1/layouts/bootstrap',
      payload: { name: 'L', state },
    });
    expect(first.json().created).toBe(true);
    expect(second.json().created).toBe(false);
    expect(second.json().layouts).toHaveLength(1);
  });
});
