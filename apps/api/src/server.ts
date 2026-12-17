import type { FastifyRequest } from 'fastify';
import { Redis } from 'ioredis';
import { buildApp } from './app';
import { createDb } from './db/client';
import { loadEnv } from './env';
import { createAuth } from './lib/auth';
import { createMarketRepo } from './market/repo';
import { createLayoutRepo } from './layouts/repo';
import { createAlertRepo } from './alerts/repo';
import { createScriptRepo } from './scripts/repo';
import { createAlertStream } from './alerts/stream';
import { createPaperRepo } from './paper/repo';
import { createUserStream } from './lib/user-stream';
import { toHeaders } from './lib/headers';
import { checkScriptAlert } from './lib/script-check';
import { createPushRepo } from './push/repo';
import { createSettingsRepo } from './settings/repo';

const env = loadEnv();
const { sql, db } = createDb(env.DATABASE_URL);
const auth = createAuth(db, env);
const getUserId = async (req: FastifyRequest) =>
  (await auth.api.getSession({ headers: toHeaders(req.headers) }))?.user.id ?? null;
// Pub/sub needs its own connection (a subscribed client can't run other commands).
const subscriber = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
const redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });

const app = await buildApp({
  webOrigin: env.webOrigins,
  logger: true,
  trustProxy: env.TRUST_PROXY,
  auth,
  market: createMarketRepo(sql),
  layouts: { repo: createLayoutRepo(db), getUserId },
  scripts: { repo: createScriptRepo(db), getUserId },
  settings: { repo: createSettingsRepo(db), getUserId },
  alerts: {
    repo: createAlertRepo(db),
    stream: createAlertStream(subscriber),
    getUserId,
    knownTicker: async (ticker) =>
      (await sql`SELECT 1 FROM market.symbols WHERE ticker = ${ticker} AND tier IS NOT NULL`)
        .length > 0,
    checkScript: checkScriptAlert,
  },
  push: { repo: createPushRepo(db), getUserId, publicKey: env.VAPID_PUBLIC_KEY ?? null },
  paper: {
    repo: createPaperRepo(db),
    stream: createUserStream(subscriber, 'paper:user:'),
    getUserId,
    // Tracked symbols only: untracked ones get no live prices, so orders would never fill.
    lastPrice: async (ticker) => {
      const [row] = await sql<{ price: number; quote: string }[]>`
        SELECT st.price, s.quote FROM market.symbols s
        JOIN market.symbol_stats st ON st.symbol_id = s.id
        WHERE s.ticker = ${ticker} AND s.tier IS NOT NULL`;
      return row ? { price: Number(row.price), quote: row.quote } : null;
    },
  },
  probes: { db: () => sql`select 1`, redis: () => redis.ping() },
});

const shutdown = async () => {
  // `docker stop` kills after 10 s: leave by ourselves before that, whatever still hangs.
  setTimeout(() => process.exit(1), 8_000).unref();
  await app.close();
  await Promise.allSettled([sql.end(), redis.quit(), subscriber.quit()]);
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
