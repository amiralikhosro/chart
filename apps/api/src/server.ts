import { Redis } from 'ioredis';
import { buildApp } from './app';
import { createDb } from './db/client';
import { loadEnv } from './env';
import { createAuth } from './lib/auth';
import { createMarketRepo } from './market/repo';

const env = loadEnv();
const { sql, db } = createDb(env.DATABASE_URL);
const redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });

const app = await buildApp({
  webOrigin: env.WEB_ORIGIN,
  logger: true,
  auth: createAuth(db, env),
  market: createMarketRepo(sql),
  probes: { db: () => sql`select 1`, redis: () => redis.ping() },
});

const shutdown = async () => {
  await app.close();
  await Promise.allSettled([sql.end(), redis.quit()]);
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
