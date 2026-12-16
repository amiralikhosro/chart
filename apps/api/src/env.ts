import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  /** Comma-separated browser origins (localhost + LAN). First is the primary. */
  WEB_ORIGIN: z.string().min(1),
  // The .env.example placeholder is public: refuse to sign sessions with it.
  BETTER_AUTH_SECRET: z
    .string()
    .min(32)
    .refine((s) => !/change-?me/i.test(s), 'Set a real BETTER_AUTH_SECRET (not the example value)'),
  BETTER_AUTH_URL: z.url(),
  /** Resend API key — required in production for OTP / verification mail. */
  RESEND_API_KEY: z
    .string()
    .min(1)
    .optional()
    .or(z.literal('').transform(() => undefined)),
  /** From address for Resend (verify a domain in Resend, or use onboarding@resend.dev for tests). */
  MAIL_FROM: z.string().min(3).default('Charting <onboarding@resend.dev>'),
  /** Web Push public key (base64url); push is off when unset. */
  VAPID_PUBLIC_KEY: z
    .string()
    .regex(/^[A-Za-z0-9_-]{80,100}$/)
    .optional()
    .or(z.literal('').transform(() => undefined)),
});

export type Env = z.infer<typeof Env> & {
  /** Parsed `WEB_ORIGIN` list (primary first). */
  webOrigins: string[];
};

function parseOrigins(raw: string): string[] {
  const origins = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (origins.length === 0) {
    throw new Error('WEB_ORIGIN must list at least one URL');
  }
  for (const origin of origins) {
    const parsed = z.url().safeParse(origin);
    if (!parsed.success) {
      throw new Error(`Invalid WEB_ORIGIN entry "${origin}"`);
    }
  }
  return origins;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = Env.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  const webOrigins = parseOrigins(parsed.data.WEB_ORIGIN);
  return { ...parsed.data, WEB_ORIGIN: webOrigins[0]!, webOrigins };
}
