import type { FastifyInstance } from 'fastify';
import type { Auth } from '../lib/auth';
import { toHeaders } from '../lib/headers';

/** Bridges Fastify to Better Auth's Fetch-based handler. */
export function authRoutes(app: FastifyInstance, auth: Auth) {
  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(request, reply) {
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
