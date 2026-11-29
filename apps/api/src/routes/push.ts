import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { allowedPushEndpoint } from '../push/endpoint';
import type { PushRepo } from '../push/repo';
import type { GetUserId } from './layouts';

const b64url = z
  .string()
  .min(16)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+=*$/);

const Subscription = z.object({
  endpoint: z.string().max(2048).refine(allowedPushEndpoint, 'Not a browser push service endpoint'),
  keys: z.object({ p256dh: b64url, auth: b64url }),
});
const Unsubscribe = z.object({ endpoint: z.string().max(2048) });

const bad = (e: z.ZodError) => ({ error: 'bad_request', message: z.prettifyError(e) });

/**
 * Web Push for alerts: the VAPID public key (null when push is off) and the signed-in
 * user's browser subscriptions. services/alerts sends the pushes.
 */
export function pushRoutes(
  app: FastifyInstance,
  deps: { repo: PushRepo; getUserId: GetUserId; publicKey: string | null },
) {
  app.get('/v1/push/key', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return { publicKey: deps.publicKey };
  });

  app.register(
    async (r) => {
      r.decorateRequest('userId', '');
      r.addHook('preHandler', async (req, reply) => {
        const userId = await deps.getUserId(req);
        if (!userId)
          return reply.code(401).send({ error: 'unauthorized', message: 'Sign in required' });
        req.userId = userId;
      });

      r.get('/', async (req, reply) => {
        reply.header('cache-control', 'no-store');
        return { count: await deps.repo.count(req.userId) };
      });

      r.post('/', async (req, reply) => {
        if (!deps.publicKey)
          return reply.code(503).send({ error: 'unavailable', message: 'Push is not configured' });
        const body = Subscription.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(body.error));
        const saved = await deps.repo.save(req.userId, {
          endpoint: body.data.endpoint,
          p256dh: body.data.keys.p256dh,
          auth: body.data.keys.auth,
          userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
        });
        if (saved === 'limit')
          return reply.code(409).send({ error: 'limit', message: 'Too many devices' });
        if (saved === 'conflict')
          return reply
            .code(409)
            .send({ error: 'conflict', message: 'This subscription belongs to another browser' });
        return reply.code(201).send({ ok: true });
      });

      // DELETE with a body: the endpoint identifies the browser.
      r.delete('/', async (req, reply) => {
        const body = Unsubscribe.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(body.error));
        await deps.repo.remove(req.userId, body.data.endpoint);
        return reply.code(204).send();
      });
    },
    { prefix: '/v1/push/subscriptions' },
  );
}
