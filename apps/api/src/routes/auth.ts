import type { FastifyInstance } from 'fastify';
import type { Auth } from '../lib/auth';
import { toHeaders } from '../lib/headers';

/** Requests that mail a code to the address in their body. */
const MAILS =
  /\/(sign-up\/email|send-verification-otp|request-password-reset|forget-password\/email-otp)$/;
const MAILS_PER_HOUR = 8;
const HOUR_MS = 3_600_000;

/**
 * Codes one address can be sent per hour, whoever asks: the per-IP limits don't stop many
 * addresses from flooding one inbox, or from collecting fresh guesses at its codes.
 */
export function mailLimiter(now: () => number = Date.now) {
  const sent = new Map<string, number[]>();
  return (email: string): boolean => {
    const key = email.trim().toLowerCase();
    const t = now();
    const recent = (sent.get(key) ?? []).filter((at) => t - at < HOUR_MS);
    if (recent.length >= MAILS_PER_HOUR) return false;
    if (sent.size > 10_000)
      for (const [k, at] of sent) if (t - at.at(-1)! >= HOUR_MS) sent.delete(k);
    sent.set(key, [...recent, t]);
    return true;
  };
}

/** Bridges Fastify to Better Auth's Fetch-based handler. */
export function authRoutes(app: FastifyInstance, auth: Auth) {
  const mayMail = mailLimiter();
  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(request, reply) {
      const email = (request.body as { email?: unknown } | null)?.email;
      const path = request.url.split('?')[0]!;
      // The same answer with or without an account.
      if (MAILS.test(path) && typeof email === 'string' && !mayMail(email))
        return reply.code(429).send({
          code: 'TOO_MANY_CODES',
          message: 'Too many codes were sent to this address. Try again in an hour.',
        });
      const url = new URL(request.url, `${request.protocol}://${request.host}`);
      const headers = toHeaders(request.headers);
      // Rate limits key on this: the socket address, never a client-supplied header.
      for (const h of ['x-forwarded-for', 'x-real-ip', 'x-client-ip']) headers.delete(h);
      headers.set('x-client-ip', request.ip);
      const response = await auth.handler(
        new Request(url, {
          method: request.method,
          headers,
          ...(request.body ? { body: JSON.stringify(request.body) } : {}),
        }),
      );
      reply.status(response.status);
      response.headers.forEach((value, key) => reply.header(key, value));
      return reply.send(response.body ? await response.text() : null);
    },
  });
}
