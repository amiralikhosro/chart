import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { SettingsResponse, UserSettings } from '@repo/types';
import type { SettingsRepo } from '../settings/repo';
import { settingsRoutes } from './settings';

function memoryRepo(): SettingsRepo {
  const rows = new Map<string, SettingsResponse>();
  return {
    get: async (u) => rows.get(u) ?? { settings: null, updatedAt: null },
    put: async (u, settings: UserSettings) => {
      const r = { settings, updatedAt: new Date(0).toISOString() };
      rows.set(u, r);
      return r;
    },
  };
}

async function app(user: string | null = 'u1') {
  const a = Fastify();
  const repo = memoryRepo();
  settingsRoutes(a, repo, async (req) =>
    user === null ? null : ((req.headers['x-user'] as string | undefined) ?? user),
  );
  await a.ready();
  return a;
}

describe('settings routes', () => {
  it('needs a session', async () => {
    const a = await app(null);
    expect((await a.inject({ url: '/v1/settings' })).statusCode).toBe(401);
  });

  it('starts empty, saves, and keeps users apart', async () => {
    const a = await app();
    expect((await a.inject({ url: '/v1/settings' })).json()).toEqual({
      settings: null,
      updatedAt: null,
    });
    const put = await a.inject({
      method: 'PUT',
      url: '/v1/settings',
      payload: { settings: { theme: 'light', favoriteTools: ['fib'], junk: 1 } },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().settings).toEqual({ theme: 'light', favoriteTools: ['fib'] });
    expect((await a.inject({ url: '/v1/settings' })).json().settings.theme).toBe('light');
    const other = await a.inject({ url: '/v1/settings', headers: { 'x-user': 'u2' } });
    expect(other.json().settings).toBeNull();
  });

  it('rejects invalid settings', async () => {
    const a = await app();
    for (const settings of [{ theme: 'neon' }, { savedColors: Array(100).fill('#fff') }]) {
      const res = await a.inject({ method: 'PUT', url: '/v1/settings', payload: { settings } });
      expect(res.statusCode).toBe(400);
    }
  });
});
