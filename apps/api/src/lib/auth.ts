import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { Db } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../env';

export function createAuth(db: Db, env: Env) {
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.WEB_ORIGIN],
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    emailAndPassword: { enabled: true },
    // On in every environment (Better Auth only enables it in production by default), keyed
    // by the client IP the Fastify bridge sets in `x-client-ip` from the socket: clients
    // can't rotate it with a forged X-Forwarded-For.
    rateLimit: {
      enabled: true,
      storage: 'memory',
      window: 60,
      max: 100,
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/sign-up/email': { window: 3600, max: 10 },
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: ['x-client-ip'] } },
    // OAuth providers (Google, Apple, GitHub) are added in Phase 1.
  });
}

export type Auth = ReturnType<typeof createAuth>;
