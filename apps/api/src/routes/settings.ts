import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { UserSettings } from '@repo/types';
import type { SettingsRepo } from '../settings/repo';
import type { GetUserId } from './layouts';

/** Presets and screens are small; this leaves room without accepting junk. */
const MAX_BODY = 256 * 1024;
const Put = z.object({ settings: UserSettings });

export function settingsRoutes(app: FastifyInstance, repo: SettingsRepo, getUserId: GetUserId) {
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

      r.get('/', async (req) => repo.get(req.userId));

      r.put('/', { bodyLimit: MAX_BODY }, async (req, reply) => {
        const body = Put.safeParse(req.body);
        if (!body.success)
          return reply
            .code(400)
            .send({ error: 'bad_request', message: z.prettifyError(body.error) });
        return repo.put(req.userId, body.data.settings);
      });
    },
    { prefix: '/v1/settings' },
  );
}
