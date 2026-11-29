import { Redis } from 'ioredis';
import { buildApp } from './app';
import { createDb } from './db/client';
import { loadEnv } from './env';
import { createAuth } from './lib/auth';
import { createMarketRepo } from './market/repo';
import { createLayoutRepo } from './layouts/repo';
import { toHeaders } from './lib/headers';

const env = loadEnv();
const { sql, db } = createDb(env.DATABASE_URL);
const auth = createAuth(db, env);
const redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });

const app = await buildApp({
  webOrigin: env.WEB_ORIGIN,
  logger: true,
  auth,
  market: createMarketRepo(sql),
  layouts: {
    repo: createLayoutRepo(db),
    getUserId: async (req) =>
      (await auth.api.getSession({ headers: toHeaders(req.headers) }))?.user.id ?? null,
  },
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
