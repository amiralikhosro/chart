import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { PushRepo } from '../push/repo';
import { pushRoutes } from './push';

const KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA', auth: 'tBHItJI5svbpez7KI4CCXg' };
const FCM = 'https://fcm.googleapis.com/fcm/send/abc';

async function app(
  opts: { user?: string | null; key?: string | null; repo?: Partial<PushRepo> } = {},
) {
  const repo: PushRepo = {
    save: vi.fn(async () => 'ok' as const),
    remove: vi.fn(async () => true),
    count: vi.fn(async () => 1),
    ...opts.repo,
  };
  const a = Fastify();
  pushRoutes(a, {
    repo,
    getUserId: async () => (opts.user === undefined ? 'u1' : opts.user),
    publicKey: opts.key === undefined ? 'BPUBLIC' : opts.key,
  });
  await a.ready();
  return { a, repo };
}

describe('push routes', () => {
  it('serves the public key without auth (null when push is off)', async () => {
    const { a } = await app({ user: null });
    expect((await a.inject('/v1/push/key')).json()).toEqual({ publicKey: 'BPUBLIC' });
    const off = await app({ key: null });
    expect((await off.a.inject('/v1/push/key')).json()).toEqual({ publicKey: null });
  });

  it('saves a subscription for the signed-in user', async () => {
    const { a, repo } = await app();
    const res = await a.inject({
      method: 'POST',
      url: '/v1/push/subscriptions',
      payload: { endpoint: FCM, keys: KEYS },
      headers: { 'user-agent': 'Test' },
    });
    expect(res.statusCode).toBe(201);
    expect(repo.save).toHaveBeenCalledWith('u1', { endpoint: FCM, ...KEYS, userAgent: 'Test' });
  });

  it('refuses endpoints outside the push services, anonymous users and the device cap', async () => {
    const { a, repo } = await app();
    const evil = await a.inject({
      method: 'POST',
      url: '/v1/push/subscriptions',
      payload: { endpoint: 'https://10.0.0.1/x', keys: KEYS },
    });
    expect(evil.statusCode).toBe(400);
    expect(repo.save).not.toHaveBeenCalled();
    const anon = await app({ user: null });
    expect(
      (await anon.a.inject({ method: 'POST', url: '/v1/push/subscriptions', payload: {} }))
        .statusCode,
    ).toBe(401);
    const full = await app({ repo: { save: vi.fn(async () => 'limit' as const) } });
    expect(
      (
        await full.a.inject({
          method: 'POST',
          url: '/v1/push/subscriptions',
          payload: { endpoint: FCM, keys: KEYS },
        })
      ).statusCode,
    ).toBe(409);
    const off = await app({ key: null });
    expect(
      (
        await off.a.inject({
          method: 'POST',
          url: '/v1/push/subscriptions',
          payload: { endpoint: FCM, keys: KEYS },
        })
      ).statusCode,
    ).toBe(503);
  });

  it('removes a subscription by endpoint', async () => {
    const { a, repo } = await app();
    const res = await a.inject({
      method: 'DELETE',
      url: '/v1/push/subscriptions',
      payload: { endpoint: FCM },
    });
    expect(res.statusCode).toBe(204);
    expect(repo.remove).toHaveBeenCalledWith('u1', FCM);
  });
});
