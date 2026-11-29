import type { FastifyInstance } from 'fastify';
import type { HealthStatus } from '@repo/types';

export interface HealthProbes {
  db: () => Promise<unknown>;
  redis: () => Promise<unknown>;
}

async function probe(fn: () => Promise<unknown>): Promise<'ok' | 'error'> {
  try {
    await fn();
    return 'ok';
  } catch {
    return 'error';
  }
}

export function healthRoutes(app: FastifyInstance, probes: HealthProbes) {
  app.get('/health', async (_req, reply) => {
    const [db, redis] = await Promise.all([probe(probes.db), probe(probes.redis)]);
    const checks = { db, redis };
    const body: HealthStatus = {
      status: Object.values(checks).every((c) => c === 'ok') ? 'ok' : 'degraded',
      checks,
    };
    return reply.code(body.status === 'ok' ? 200 : 503).send(body);
  });
}
