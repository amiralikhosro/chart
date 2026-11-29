import cors from '@fastify/cors';
import Fastify from 'fastify';
import type { Auth } from './lib/auth';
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

export interface AppDeps {
  webOrigin: string;
  probes: HealthProbes;
  auth?: Auth;
  market?: MarketRepo;
  layouts?: { repo: LayoutRepo; getUserId: GetUserId };
  scripts?: { repo: ScriptRepo; getUserId: GetUserId };
  alerts?: {
    repo: AlertRepo;
    stream: AlertStream;
    getUserId: GetUserId;
    knownTicker: (ticker: string) => Promise<boolean>;
  };
  logger?: boolean;
}

export async function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: deps.logger ?? false });
  await app.register(cors, {
    origin: deps.webOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  });
  healthRoutes(app, deps.probes);
  if (deps.auth) authRoutes(app, deps.auth);
  if (deps.market) marketRoutes(app, deps.market);
  if (deps.layouts) layoutRoutes(app, deps.layouts.repo, deps.layouts.getUserId);
  if (deps.scripts) scriptRoutes(app, deps.scripts.repo, deps.scripts.getUserId);
  if (deps.alerts) alertRoutes(app, { ...deps.alerts, webOrigin: deps.webOrigin });
  return app;
}
