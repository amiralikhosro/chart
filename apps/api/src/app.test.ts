import { describe, expect, it } from 'vitest';
import { buildApp } from './app';

const ok = async () => undefined;
const fail = async () => {
  throw new Error('down');
};

describe('GET /health', () => {
  it('returns 200 when all dependencies are up', async () => {
    const app = await buildApp({
      webOrigin: 'http://localhost:3000',
      probes: { db: ok, redis: ok },
    });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', checks: { db: 'ok', redis: 'ok' } });
  });

  it('returns 503 and names the failing dependency', async () => {
    const app = await buildApp({
      webOrigin: 'http://localhost:3000',
      probes: { db: ok, redis: fail },
    });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'degraded', checks: { db: 'ok', redis: 'error' } });
  });
});
