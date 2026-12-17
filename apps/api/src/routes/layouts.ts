import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CreateLayout, LayoutName, LayoutState, UpdateLayout } from '@repo/types';
import type { LayoutRepo } from '../layouts/repo';

/** Resolves the signed-in user for a request (Better Auth session), or null. */
export type GetUserId = (req: FastifyRequest) => Promise<string | null>;

const Id = z.uuid();
const Bootstrap = z.object({ name: LayoutName, state: LayoutState });
/** Room for the drawings of many symbols: a full brush stroke takes up to 20 KB. */
const MAX_BODY = 2 * 1024 * 1024;

const bad = (e: z.ZodError) => ({ error: 'bad_request', message: z.prettifyError(e) });

export function layoutRoutes(app: FastifyInstance, repo: LayoutRepo, getUserId: GetUserId) {
  app.register(
    async (r) => {
      r.decorateRequest('userId', '');
      r.addHook('preHandler', async (req, reply) => {
        const userId = await getUserId(req);
        if (!userId)
          return reply.code(401).send({ error: 'unauthorized', message: 'Sign in required' });
        req.userId = userId;
      });
      r.addHook('onSend', async (_req, reply) => {
        reply.header('cache-control', 'no-store');
      });

      r.get('/', async (req) => ({ layouts: await repo.list(req.userId) }));

      r.post('/', { bodyLimit: MAX_BODY }, async (req, reply) => {
        const body = CreateLayout.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(body.error));
        const created = await repo.create(req.userId, body.data.name, body.data.state);
        if (!created) {
          return reply
            .code(409)
            .send({ error: 'limit', message: 'Layout limit reached; delete one first' });
        }
        return reply.code(201).send(created);
      });

      r.post('/bootstrap', { bodyLimit: MAX_BODY }, async (req, reply) => {
        const body = Bootstrap.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(body.error));
        return repo.bootstrap(req.userId, body.data.name, body.data.state);
      });

      r.get<{ Params: { id: string } }>('/:id', async (req, reply) => {
        const found = Id.safeParse(req.params.id).success
          ? await repo.get(req.userId, req.params.id)
          : null;
        return found ?? reply.code(404).send({ error: 'not_found', message: 'No such layout' });
      });

      r.put<{ Params: { id: string } }>('/:id', { bodyLimit: MAX_BODY }, async (req, reply) => {
        if (!Id.safeParse(req.params.id).success)
          return reply.code(404).send({ error: 'not_found' });
        const body = UpdateLayout.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(body.error));
        const res = await repo.update(req.userId, req.params.id, body.data);
        if (!res) return reply.code(404).send({ error: 'not_found', message: 'No such layout' });
        // 409 carries the server copy so the client can adopt it instead of retrying blindly.
        if ('conflict' in res)
          return reply.code(409).send({ error: 'conflict', current: res.conflict });
        return res.ok;
      });

      r.delete<{ Params: { id: string } }>('/:id', async (req, reply) => {
        const ok =
          Id.safeParse(req.params.id).success && (await repo.remove(req.userId, req.params.id));
        return ok ? reply.code(204).send() : reply.code(404).send({ error: 'not_found' });
      });
    },
    { prefix: '/v1/layouts' },
  );
}

declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
  }
}
