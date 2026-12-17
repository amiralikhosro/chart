import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateAlert, UpdateAlert } from '@repo/types';
import type { AlertRepo } from '../alerts/repo';
import type { AlertStream } from '../alerts/stream';
import { serveUserEvents } from '../lib/user-stream';
import type { GetUserId } from './layouts';

const Id = z.uuid();
const EventsQuery = z.object({
  since: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const bad = (e: z.ZodError) => ({ error: 'bad_request', message: z.prettifyError(e) });

export function alertRoutes(
  app: FastifyInstance,
  deps: {
    repo: AlertRepo;
    stream: AlertStream;
    getUserId: GetUserId;
    /** Alerts only fire for symbols that have live data. */
    knownTicker: (ticker: string) => Promise<boolean>;
    /** Script alerts must compile and have the chosen alert condition (error or null). */
    checkScript: (source: string, alertIndex: number) => string | null;
    webOrigin: string | string[];
  },
) {
  const { repo } = deps;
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
        return { alerts: await repo.list(req.userId) };
      });

      r.post('/', async (req, reply) => {
        const body = CreateAlert.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(body.error));
        if (!(await deps.knownTicker(body.data.ticker))) {
          return reply
            .code(400)
            .send({ error: 'bad_request', message: `No market data for ${body.data.ticker}` });
        }
        if (body.data.kind === 'script') {
          const problem = deps.checkScript(body.data.source, body.data.alertIndex);
          if (problem) return reply.code(400).send({ error: 'bad_request', message: problem });
        }
        const created = await repo.create(req.userId, body.data);
        if (!created)
          return reply.code(409).send({ error: 'limit', message: 'Alert limit reached' });
        return reply.code(201).send(created);
      });

      r.put<{ Params: { id: string } }>('/:id', async (req, reply) => {
        if (!Id.safeParse(req.params.id).success)
          return reply.code(404).send({ error: 'not_found' });
        const body = UpdateAlert.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(body.error));
        if (body.data.status !== 'paused') {
          // Any other edit re-arms it: a script that can't run must not look active.
          const script = await repo.script(req.userId, req.params.id);
          const problem = script && deps.checkScript(script.source, script.alertIndex);
          if (problem) return reply.code(400).send({ error: 'bad_request', message: problem });
        }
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

      r.get('/events', async (req, reply) => {
        const q = EventsQuery.safeParse(req.query);
        if (!q.success) return reply.code(400).send(bad(q.error));
        reply.header('cache-control', 'no-store');
        return { events: await repo.events(req.userId, q.data.since, q.data.limit) };
      });

      // Server-sent events: one line of JSON per fired alert for this user.
      r.get('/stream', (req, reply) =>
        serveUserEvents(req, reply, {
          stream: deps.stream,
          userId: req.userId,
          event: 'alert',
          webOrigin: deps.webOrigin,
        }),
      );
    },
    { prefix: '/v1/alerts' },
  );
}
