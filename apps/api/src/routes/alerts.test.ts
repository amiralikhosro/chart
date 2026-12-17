import { describe, expect, it } from 'vitest';
import type { Alert } from '@repo/types';
import { buildApp } from '../app';
import { MAX_ALERTS_PER_USER, type AlertRepo } from '../alerts/repo';
import type { AlertListener, AlertStream } from '../alerts/stream';

const ok = async () => undefined;

function memoryRepo(brokenScript = false): AlertRepo {
  const rows = new Map<string, Alert & { userId: string }>();
  let n = 0;
  const strip = ({ userId: _u, ...a }: Alert & { userId: string }): Alert => a;
  return {
    list: async (u) => [...rows.values()].filter((r) => r.userId === u).map(strip),
    create: async (userId, input) => {
      if ([...rows.values()].filter((r) => r.userId === userId).length >= MAX_ALERTS_PER_USER)
        return null;
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
      const row: Alert & { userId: string } = {
        id,
        userId,
        kind: input.kind,
        ticker: input.ticker,
        condition: input.kind === 'script' ? null : input.condition,
        price: input.kind === 'price' ? input.price : null,
        interval: input.kind === 'script' ? input.interval : null,
        scriptName: input.kind === 'script' ? input.name : null,
        alertIndex: input.kind === 'script' ? input.alertIndex : null,
        line: input.kind === 'drawing' ? input.line : null,
        drawingId: input.kind === 'drawing' ? input.drawingId : null,
        frequency: input.frequency,
        message: input.message,
        webhookUrl: input.webhookUrl,
        status: 'active' as const,
        error: null,
        lastWebhook: null,
        lastTriggeredAt: null,
        createdAt: '',
      };
      rows.set(id, row);
      return { ...strip(row), webhookSecret: 'secret' };
    },
    update: async (u, id, patch) => {
      const r = rows.get(id);
      if (!r || r.userId !== u) return null;
      Object.assign(r, patch, { status: patch.status ?? 'active' });
      return strip(r);
    },
    remove: async (u, id) => (rows.get(id)?.userId === u ? rows.delete(id) : false),
    script: async () => (brokenScript ? { source: 'broken', alertIndex: 0 } : null),
    events: async () => [],
  };
}

function fakeStream() {
  const subs = new Map<string, Set<AlertListener>>();
  const stream: AlertStream = {
    subscribe(userId, l) {
      if (!subs.has(userId)) subs.set(userId, new Set());
      subs.get(userId)!.add(l);
      return () => subs.get(userId)!.delete(l);
    },
  };
  return {
    stream,
    emit: (userId: string, payload: string) => subs.get(userId)?.forEach((l) => l(payload)),
    subs,
  };
}

async function setup(user: string | null = 'alice', brokenScript = false) {
  const s = fakeStream();
  const app = await buildApp({
    webOrigin: 'http://localhost:3000',
    probes: { db: ok, redis: ok },
    alerts: {
      repo: memoryRepo(brokenScript),
      stream: s.stream,
      getUserId: async () => user,
      knownTicker: async (t) => t !== 'BINANCE:NODATA',
      checkScript: (source: string) => (source.includes('alert(') ? null : 'no alert'),
    },
  });
  return { app, ...s };
}

const ID = '00000000-0000-4000-8000-000000000001';
const body = { ticker: 'BINANCE:BTCUSDT', condition: 'crossing_up', price: 60000 };

describe('alert routes', () => {
  it('refuses to resume a script that no longer runs, but lets it be paused', async () => {
    const { app } = await setup('alice', true);
    await app.inject({ method: 'POST', url: '/v1/alerts', payload: body });
    const put = (status: string) =>
      app.inject({ method: 'PUT', url: `/v1/alerts/${ID}`, payload: { status } });
    const resumed = await put('active');
    expect(resumed.statusCode).toBe(400);
    expect(resumed.json().message).toBe('no alert');
    expect((await put('paused')).statusCode).toBe(200);
  });

  it('requires a session', async () => {
    const { app } = await setup(null);
    expect((await app.inject('/v1/alerts')).statusCode).toBe(401);
  });

  it('creates with defaults and returns the webhook secret once', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'POST', url: '/v1/alerts', payload: body });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      frequency: 'once',
      message: '',
      webhookUrl: null,
      webhookSecret: 'secret',
    });
    const list = (await app.inject('/v1/alerts')).json().alerts;
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('webhookSecret');
  });

  it('validates tickers, prices and webhook URLs', async () => {
    const { app } = await setup();
    const post = (p: object) =>
      app.inject({ method: 'POST', url: '/v1/alerts', payload: { ...body, ...p } });
    expect((await post({ ticker: 'btc' })).statusCode).toBe(400);
    expect((await post({ ticker: 'BINANCE:NODATA' })).json().message).toContain('No market data');
    expect((await post({ price: -1 })).statusCode).toBe(400);
    expect((await post({ webhookUrl: 'ftp://example.com/x' })).statusCode).toBe(400);
    expect((await post({ webhookUrl: 'https://example.com/hook' })).statusCode).toBe(201);
  });

  it('creates trend line alerts and validates the line', async () => {
    const { app } = await setup();
    const line = { t1: 1000, p1: 100, t2: 2000, p2: 110, extend: 'right' };
    const post = (p: object) =>
      app.inject({
        method: 'POST',
        url: '/v1/alerts',
        payload: { kind: 'drawing', ticker: body.ticker, condition: 'crossing_down', line, ...p },
      });
    const res = await post({ drawingId: 'd1' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ kind: 'drawing', line, drawingId: 'd1' });
    expect((await post({ line: { ...line, t2: 500 } })).statusCode).toBe(400);
    expect((await post({ line: { ...line, extend: 'up' } })).statusCode).toBe(400);
    expect((await post({ condition: undefined })).statusCode).toBe(400);
  });

  it('creates script alerts after checking the script', async () => {
    const { app } = await setup();
    const script = {
      kind: 'script',
      ticker: 'BINANCE:BTCUSDT',
      interval: '1h',
      name: 'RSI',
      source: 'indicator "x"\nalert(close > open, "up")',
      alertIndex: 0,
    };
    const res = await app.inject({ method: 'POST', url: '/v1/alerts', payload: script });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      kind: 'script',
      interval: '1h',
      scriptName: 'RSI',
      price: null,
    });
    const bad = await app.inject({
      method: 'POST',
      url: '/v1/alerts',
      payload: { ...script, source: 'indicator "x"' },
    });
    expect(bad.json()).toMatchObject({ message: 'no alert' });
    const noInterval = await app.inject({
      method: 'POST',
      url: '/v1/alerts',
      payload: { ...script, interval: '7m' },
    });
    expect(noInterval.statusCode).toBe(400);
  });

  it('pauses, edits (re-arms) and deletes', async () => {
    const { app } = await setup();
    const { id } = (await app.inject({ method: 'POST', url: '/v1/alerts', payload: body })).json();
    const paused = await app.inject({
      method: 'PUT',
      url: `/v1/alerts/${id}`,
      payload: { status: 'paused' },
    });
    expect(paused.json().status).toBe('paused');
    const edited = await app.inject({
      method: 'PUT',
      url: `/v1/alerts/${id}`,
      payload: { price: 61000 },
    });
    expect(edited.json()).toMatchObject({ price: 61000, status: 'active' });
    expect((await app.inject({ method: 'DELETE', url: `/v1/alerts/${id}` })).statusCode).toBe(204);
  });

  it('caps alerts per user', async () => {
    const { app } = await setup();
    for (let i = 0; i < MAX_ALERTS_PER_USER; i++) {
      await app.inject({ method: 'POST', url: '/v1/alerts', payload: body });
    }
    expect(
      (await app.inject({ method: 'POST', url: '/v1/alerts', payload: body })).statusCode,
    ).toBe(409);
  });

  it('streams only this user’s alert events over SSE', async () => {
    const { app, emit, subs } = await setup('alice');
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const ac = new AbortController();
    const res = await fetch(`${address}/v1/alerts/stream`, { signal: ac.signal });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    const reader = res.body!.getReader();
    await expect.poll(() => subs.get('alice')?.size ?? 0).toBe(1);
    emit('bob', '{"x":0}');
    emit('alice', '{"x":1}');
    let text = '';
    while (!text.includes('{"x":1}')) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain('event: alert\ndata: {"x":1}');
    expect(text).not.toContain('{"x":0}');
    ac.abort();
    await expect.poll(() => subs.get('alice')?.size ?? 0).toBe(0);
    await app.close();
  });
});
