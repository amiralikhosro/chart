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
    .refine(
      (s) => !/change-?me|replace_?with/i.test(s),
      'Set a real BETTER_AUTH_SECRET (not the example value)',
    ),
  BETTER_AUTH_URL: z.url(),
  /**
   * Reverse proxies in front of the API, so rate limits see the client's address: a hop count
   * (`1`) or their addresses/ranges (`10.0.0.0/8,127.0.0.1`). Unset: no proxy, and
   * X-Forwarded-For is ignored (anybody can send it).
   */
  TRUST_PROXY: z
    .string()
    .default('')
    .transform((s): number | string[] | false =>
      /^\d+$/.test(s.trim()) ? Number(s) : s.trim() ? s.split(',').map((p) => p.trim()) : false,
    ),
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

/** This machine or a private network: development with phones on the Wi-Fi works there. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || /\.(localhost|local|test|internal)$/.test(h)) return true;
  if (h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h)) return true;
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (!ip) return false;
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = Env.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  const webOrigins = parseOrigins(parsed.data.WEB_ORIGIN);
  // Outside production every sign-in code is 123456: on a public address anybody could take
  // over any account.
  if (parsed.data.NODE_ENV !== 'production') {
    const open = [parsed.data.BETTER_AUTH_URL, ...webOrigins].find(
      (u) => !isPrivateHost(new URL(u).hostname),
    );
    if (open) throw new Error(`Set NODE_ENV=production to serve a public address (${open})`);
  }
  return { ...parsed.data, WEB_ORIGIN: webOrigins[0]!, webOrigins };
}
