import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SaveScript } from '@repo/types';
import type { ScriptRepo } from '../scripts/repo';
import type { GetUserId } from './layouts';

const Id = z.uuid();
const LibraryQuery = z.object({
  q: z.string().trim().max(80).default(''),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const bad = (e: z.ZodError) => ({ error: 'bad_request', message: z.prettifyError(e) });
/** Sources are capped at 64 KiB; leave room for JSON escaping and the other fields. */
const BODY_LIMIT = 256 * 1024;

export function scriptRoutes(app: FastifyInstance, repo: ScriptRepo, getUserId: GetUserId) {
  // Public library: readable without an account.
  app.get('/v1/scripts/public', async (req, reply) => {
    const q = LibraryQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send(bad(q.error));
    reply.header('cache-control', 'public, max-age=30');
    return { scripts: await repo.publicLibrary(q.data.q, q.data.limit) };
  });

  app.register(
    async (r) => {
      r.decorateRequest('userId', '');
      r.addHook('preHandler', async (req, reply) => {
        const userId = await getUserId(req);
        if (!userId)
          return reply.code(401).send({ error: 'unauthorized', message: 'Sign in required' });
        req.userId = userId;
      });
      r.get('/', async (req, reply) => {
        reply.header('cache-control', 'no-store');
        return { scripts: await repo.mine(req.userId) };
      });
      r.post('/', { bodyLimit: BODY_LIMIT }, async (req, reply) => {
        const body = SaveScript.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(body.error));
        const created = await repo.create(req.userId, body.data);
        if (!created)
          return reply.code(409).send({ error: 'limit', message: 'Script limit reached' });
        return reply.code(201).send(created);
      });
      r.put<{ Params: { id: string } }>('/:id', { bodyLimit: BODY_LIMIT }, async (req, reply) => {
        if (!Id.safeParse(req.params.id).success)
          return reply.code(404).send({ error: 'not_found' });
        const body = SaveScript.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(body.error));
        return (
          (await repo.update(req.userId, req.params.id, body.data)) ??
          reply.code(404).send({ error: 'not_found' })
        );
      });
      r.delete<{ Params: { id: string } }>('/:id', async (req, reply) => {
        const ok =
          Id.safeParse(req.params.id).success && (await repo.remove(req.userId, req.params.id));
        return ok ? reply.code(204).send() : reply.code(404).send({ error: 'not_found' });
      });
    },
    { prefix: '/v1/scripts/mine' },
  );
}
