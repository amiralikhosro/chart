import { constants as zlib } from 'node:zlib';
import compress from '@fastify/compress';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import type { Auth } from './lib/auth';
import { closeUserEvents } from './lib/user-stream';
import { authRoutes } from './routes/auth';
import { healthRoutes, type HealthProbes } from './routes/health';
import { marketRoutes } from './routes/market';
import { layoutRoutes, type GetUserId } from './routes/layouts';
import type { LayoutRepo } from './layouts/repo';
import { alertRoutes } from './routes/alerts';
import { scriptRoutes } from './routes/scripts';
import type { ScriptRepo } from './scripts/repo';
import type { AlertRepo } from './alerts/repo';
import type { AlertStream } from './alerts/stream';
import type { MarketRepo } from './market/repo';
import { paperRoutes, type PaperDeps } from './routes/paper';
import { pushRoutes } from './routes/push';
import { settingsRoutes } from './routes/settings';
import type { SettingsRepo } from './settings/repo';
import type { PushRepo } from './push/repo';

export interface AppDeps {
  /** Allowed browser origin(s) for CORS / SSE. */
  webOrigin: string | string[];
  probes: HealthProbes;
  auth?: Auth;
  market?: MarketRepo;
  layouts?: { repo: LayoutRepo; getUserId: GetUserId };
  scripts?: { repo: ScriptRepo; getUserId: GetUserId };
  settings?: { repo: SettingsRepo; getUserId: GetUserId };
  alerts?: {
    repo: AlertRepo;
    stream: AlertStream;
    getUserId: GetUserId;
    knownTicker: (ticker: string) => Promise<boolean>;
    checkScript: (source: string, alertIndex: number) => string | null;
  };
  paper?: Omit<PaperDeps, 'webOrigin'>;
  push?: { repo: PushRepo; getUserId: GetUserId; publicKey: string | null };
  logger?: boolean;
  /** Reverse proxies whose X-Forwarded-For is believed (`TRUST_PROXY`). */
  trustProxy?: number | string[] | false;
  /** Requests per IP per minute (tests raise it). */
  rateLimitPerMinute?: number;
}

/** A hop count trusts the nearest that many proxies. */
const trust = (p: AppDeps['trustProxy']) =>
  typeof p === 'number' ? (_address: string, hop: number) => hop < p : (p ?? false);

export async function buildApp(deps: AppDeps) {
  const webOrigins = Array.isArray(deps.webOrigin) ? deps.webOrigin : [deps.webOrigin];
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: trust(deps.trustProxy) });
  // Event streams never end by themselves: without this, closing would wait for them forever.
  app.addHook('preClose', closeUserEvents);
  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status < 500) return reply.code(status).send(err);
    // Database messages name tables and values: they belong in the log only.
    req.log.error(err);
    return reply.code(500).send({ error: 'internal', message: 'Something went wrong' });
  });
  await app.register(cors, {
    origin: webOrigins.length === 1 ? webOrigins[0] : webOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  // JSON bars/screener pages compress 4–6×. Brotli at quality 4 is about as fast as gzip
  // and smaller; small bodies are not worth the CPU. SSE streams are hijacked raw
  // responses, so they are never buffered by this.
  await app.register(compress, {
    threshold: 1024,
    encodings: ['br', 'gzip'],
    brotliOptions: { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } },
  });
  // Per-IP request budget for every route (auth has its own, stricter limits). Generous
  // for a busy workspace (quotes, depth and screener polling), tight enough to stop scraping
  // loops and floods.
  await app.register(rateLimit, {
    max: deps.rateLimitPerMinute ?? 600,
    timeWindow: '1 minute',
    allowList: (req) => req.url === '/health',
  });
  healthRoutes(app, deps.probes);
  if (deps.auth) authRoutes(app, deps.auth);
  if (deps.market) marketRoutes(app, deps.market);
  if (deps.layouts) layoutRoutes(app, deps.layouts.repo, deps.layouts.getUserId);
  if (deps.scripts) scriptRoutes(app, deps.scripts.repo, deps.scripts.getUserId);
  if (deps.settings) settingsRoutes(app, deps.settings.repo, deps.settings.getUserId);
  if (deps.alerts) alertRoutes(app, { ...deps.alerts, webOrigin: webOrigins });
  if (deps.paper) paperRoutes(app, { ...deps.paper, webOrigin: webOrigins });
  if (deps.push) pushRoutes(app, deps.push);
  return app;
}
