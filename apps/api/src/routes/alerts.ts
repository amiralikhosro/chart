import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateAlert, UpdateAlert } from '@repo/types';
import type { AlertRepo } from '../alerts/repo';
import type { AlertStream } from '../alerts/stream';
import type { GetUserId } from './layouts';

const Id = z.uuid();
const EventsQuery = z.object({
  since: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const HEARTBEAT_MS = 25_000;

const bad = (e: z.ZodError) => ({ error: 'bad_request', message: z.prettifyError(e) });

export function alertRoutes(
  app: FastifyInstance,
  deps: {
    repo: AlertRepo;
    stream: AlertStream;
    getUserId: GetUserId;
    /** Alerts only fire for symbols that have live data. */
    knownTicker: (ticker: string) => Promise<boolean>;
    webOrigin: string;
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
      r.get('/stream', (req, reply) => {
        reply.hijack(); // raw stream: CORS headers must be set here, not by the plugin
        reply.raw.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'access-control-allow-origin': deps.webOrigin,
          'access-control-allow-credentials': 'true',
          'x-accel-buffering': 'no',
        });
        reply.raw.write('retry: 5000\n\n');
        const off = deps.stream.subscribe(req.userId, (payload) => {
          reply.raw.write(`event: alert\ndata: ${payload.replace(/\n/g, '')}\n\n`);
        });
        const beat = setInterval(() => reply.raw.write(': keep-alive\n\n'), HEARTBEAT_MS);
        req.raw.on('close', () => {
          clearInterval(beat);
          off();
        });
      });
    },
    { prefix: '/v1/alerts' },
  );
}
