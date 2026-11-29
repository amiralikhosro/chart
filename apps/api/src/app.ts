import cors from '@fastify/cors';
import Fastify from 'fastify';
import type { Auth } from './lib/auth';
import { authRoutes } from './routes/auth';
import { healthRoutes, type HealthProbes } from './routes/health';

export interface AppDeps {
  webOrigin: string;
  probes: HealthProbes;
  auth?: Auth;
  logger?: boolean;
}

export async function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: deps.logger ?? false });
  await app.register(cors, { origin: deps.webOrigin, credentials: true });
  healthRoutes(app, deps.probes);
  if (deps.auth) authRoutes(app, deps.auth);
  return app;
}
