import { describe, expect, it } from 'vitest';
import type { ScriptRecord } from '@repo/types';
import { buildApp } from '../app';
import { MAX_SCRIPTS_PER_USER, type ScriptRepo } from '../scripts/repo';

const ok = async () => undefined;

function memoryRepo(): ScriptRepo {
  const rows = new Map<string, ScriptRecord & { userId: string }>();
  let n = 0;
  const strip = ({ userId: _u, ...r }: ScriptRecord & { userId: string }) => r;
  return {
    mine: async (u) => [...rows.values()].filter((r) => r.userId === u).map(strip),
    create: async (userId, input) => {
      if ([...rows.values()].filter((r) => r.userId === userId).length >= MAX_SCRIPTS_PER_USER)
        return null;
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
      const row = { id, userId, ...input, updatedAt: '' };
      rows.set(id, row);
      return strip(row);
    },
    update: async (u, id, input) => {
      const r = rows.get(id);
      if (!r || r.userId !== u) return null;
      Object.assign(r, input);
      return strip(r);
    },
    remove: async (u, id) => (rows.get(id)?.userId === u ? rows.delete(id) : false),
    publicLibrary: async (q) =>
      [...rows.values()]
        .filter((r) => r.visibility === 'public' && r.name.toLowerCase().includes(q.toLowerCase()))
        .map((r) => ({ ...strip(r), author: r.userId })),
  };
}

async function setup() {
  let user: string | null = 'alice';
  const app = await buildApp({
    webOrigin: 'http://localhost:3000',
    probes: { db: ok, redis: ok },
    scripts: { repo: memoryRepo(), getUserId: async () => user },
  });
  return { app, as: (u: string | null) => (user = u) };
}

const body = { name: 'My RSI', source: 'plot(ta.rsi(close, 14))' };

describe('script routes', () => {
  it('saves private scripts per user', async () => {
    const { app, as } = await setup();
    const created = await app.inject({ method: 'POST', url: '/v1/scripts/mine', payload: body });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      name: 'My RSI',
      visibility: 'private',
      description: '',
    });
    as('bob');
    expect((await app.inject('/v1/scripts/mine')).json().scripts).toEqual([]);
    const { id } = created.json();
    expect(
      (await app.inject({ method: 'PUT', url: `/v1/scripts/mine/${id}`, payload: body }))
        .statusCode,
    ).toBe(404);
    as(null);
    expect((await app.inject('/v1/scripts/mine')).statusCode).toBe(401);
  });

  it('publishes to the public library, readable without an account', async () => {
    const { app, as } = await setup();
    const { id } = (
      await app.inject({ method: 'POST', url: '/v1/scripts/mine', payload: body })
    ).json();
    as(null);
    expect((await app.inject('/v1/scripts/public')).json().scripts).toEqual([]);
    as('alice');
    await app.inject({
      method: 'PUT',
      url: `/v1/scripts/mine/${id}`,
      payload: { ...body, visibility: 'public' },
    });
    as(null);
    const lib = await app.inject('/v1/scripts/public?q=rsi');
    expect(lib.statusCode).toBe(200);
    expect(lib.json().scripts).toHaveLength(1);
  });

  it('validates sources', async () => {
    const { app } = await setup();
    const tooBig = await app.inject({
      method: 'POST',
      url: '/v1/scripts/mine',
      payload: { name: 'x', source: 'a'.repeat(70_000) },
    });
    expect(tooBig.statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/scripts/mine',
          payload: { name: '', source: 'x' },
        })
      ).statusCode,
    ).toBe(400);
  });
});
