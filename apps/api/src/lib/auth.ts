import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { emailOTP } from 'better-auth/plugins';
import type { Db } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../env';
import {
  DEV_OTP,
  createMailer,
  existingAccountMail,
  otpMail,
  type Mail,
  type Mailer,
} from './mailer';

/** Verification / reset codes live this long and allow this many wrong guesses. */
export const OTP_MINUTES = 10;
const OTP_ATTEMPTS = 5;
export const NAME_MAX = 64;

/** Display names: trimmed, single-spaced, no control characters, at most NAME_MAX chars. */
export function cleanName(name: unknown): string {
  return (
    String(name ?? '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, NAME_MAX)
  );
}

export interface AuthDeps {
  mailer?: Mailer;
  /** Storage override (tests use Better Auth's memory adapter). */
  database?: ReturnType<typeof drizzleAdapter>;
}

export function createAuth(db: Db | null, env: Env, deps: AuthDeps = {}) {
  const mailer = deps.mailer ?? createMailer(env);
  if (!db && !deps.database) throw new Error('createAuth needs a db or a database adapter');
  const dev = env.NODE_ENV !== 'production';
  // Mail goes out in the background: awaiting it would let response times tell apart
  // emails that have an account from ones that don't.
  const send = (mail: Mail) => {
    void mailer.send(mail).catch((e: unknown) => console.error('[mail] send failed', e));
  };
  // Set once the instance exists: the sign-up hook below needs the plugin's endpoint.
  let sendVerificationCode = (_email: string) => {};
  const auth = betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: env.webOrigins,
    database: deps.database ?? drizzleAdapter(db!, { provider: 'pg', schema }),
    emailAndPassword: {
      enabled: true,
      // No session until the address is verified. Sign-up then also answers the same for a
      // taken email as for a new one (no account enumeration); the owner gets a notice.
      requireEmailVerification: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      onExistingUserSignUp: ({ user }) => {
        // An account that never finished verifying is someone signing up again (often after
        // the first code expired): the UI now asks for a code, so send a fresh one. Without
        // it no code exists and every entry is "That code isn't right".
        if (user.emailVerified) send(existingAccountMail(user.email));
        else sendVerificationCode(user.email);
        return Promise.resolve();
      },
    },
    emailVerification: {
      // Signing in with an unverified address sends a fresh code (after the password check).
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
    },
    user: { changeEmail: { enabled: false } },
    databaseHooks: {
      user: {
        create: {
          before: (user) => {
            const name = cleanName(user.name) || cleanName(user.email.split('@')[0]);
            return Promise.resolve({ data: { ...user, name } });
          },
        },
        update: {
          before: (user) =>
            Promise.resolve(
              user.name === undefined
                ? { data: user }
                : { data: { ...user, name: cleanName(user.name) } },
            ),
        },
      },
    },
    plugins: [
      emailOTP({
        overrideDefaultEmailVerification: true,
        otpLength: 6,
        expiresIn: OTP_MINUTES * 60,
        allowedAttempts: OTP_ATTEMPTS,
        storeOTP: 'hashed',
        // No codes to addresses without an account.
        disableSignUp: true,
        // Outside production every code is DEV_OTP (mail is only logged there anyway).
        ...(dev ? { generateOTP: () => DEV_OTP } : {}),
        sendVerificationOTP: ({ email, otp, type }) => {
          send(otpMail(email, otp, type, OTP_MINUTES));
          return Promise.resolve();
        },
      }),
    ],
    // Passwordless OTP sign-in would also create accounts without a password: not offered.
    disabledPaths: ['/sign-in/email-otp'],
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
        // Sending mail: a few per minute per IP.
        '/email-otp/send-verification-otp': { window: 60, max: 3 },
        '/email-otp/request-password-reset': { window: 60, max: 3 },
        // Guessing codes: each code also dies after OTP_ATTEMPTS wrong tries.
        '/email-otp/verify-email': { window: 600, max: 20 },
        '/email-otp/reset-password': { window: 600, max: 20 },
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: ['x-client-ip'] } },
    // OAuth providers (Google, Apple, GitHub) are added in Phase 1.
  });
  sendVerificationCode = (email) => {
    auth.api
      .sendVerificationOTP({ body: { email, type: 'email-verification' } })
      .catch((e: unknown) => console.error('[auth] verification code failed', e));
  };
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
