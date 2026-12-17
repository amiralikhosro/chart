import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ModifyOrder, PlaceOrder, ResetAccount } from '@repo/types';
import { bracketError } from '../paper/bracket';
import type { PaperRepo } from '../paper/repo';
import { serveUserEvents, type UserStream } from '../lib/user-stream';
import type { GetUserId } from './layouts';

const Id = z.uuid();
const Ticker = z.string().regex(/^[A-Z0-9_]+:[A-Z0-9._-]+$/);
const bad = (message: string) => ({ error: 'bad_request', message });

export interface PaperDeps {
  repo: PaperRepo;
  stream: UserStream;
  getUserId: GetUserId;
  /** Latest price and quote currency of a symbol with live data, null when it has none. */
  lastPrice: (ticker: string) => Promise<{ price: number; quote: string } | null>;
  webOrigin: string | string[];
}

/** Accounts are kept in USDT: profits in other currencies would need an exchange rate. */
const ACCOUNT_QUOTES = new Set(['USDT', 'USD', 'USDC']);

export function paperRoutes(app: FastifyInstance, deps: PaperDeps) {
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
        return repo.state(req.userId);
      });

      r.post('/orders', async (req, reply) => {
        const body = PlaceOrder.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(z.prettifyError(body.error)));
        const last = await deps.lastPrice(body.data.ticker);
        if (last == null)
          return reply.code(400).send(bad(`No live market data for ${body.data.ticker}`));
        if (!ACCOUNT_QUOTES.has(last.quote) && !body.data.reduceOnly)
          return reply
            .code(400)
            .send(bad(`Paper trading supports USD and USDT markets, not ${last.quote}`));
        const bracket = bracketError(body.data, last.price);
        if (bracket) return reply.code(400).send(bad(bracket));
        const res = await repo.place(req.userId, body.data);
        if ('error' in res) return reply.code(409).send({ error: 'limit', message: res.error });
        return reply.code(201).send(res.order);
      });

      r.patch<{ Params: { id: string } }>('/orders/:id', async (req, reply) => {
        if (!Id.safeParse(req.params.id).success)
          return reply.code(404).send({ error: 'not_found' });
        const body = ModifyOrder.safeParse(req.body);
        if (!body.success) return reply.code(400).send(bad(z.prettifyError(body.error)));
        const res = await repo.modify(
          req.userId,
          req.params.id,
          body.data,
          async (ticker) => (await deps.lastPrice(ticker))?.price ?? null,
        );
        if (res === 'not_found') return reply.code(404).send({ error: 'not_found' });
        if (res === 'not_open')
          return reply.code(409).send({ error: 'conflict', message: 'Order is no longer open' });
        if (res === 'bracket')
          return reply
            .code(400)
            .send(bad('The order price must stay between its take profit and stop loss'));
        if (res === 'invalid')
          return reply.code(400).send(bad('That price does not apply to this order type'));
        return res;
      });

      r.delete<{ Params: { id: string } }>('/orders/:id', async (req, reply) => {
        const ok =
          Id.safeParse(req.params.id).success && (await repo.cancel(req.userId, req.params.id));
        return ok ? reply.code(204).send() : reply.code(404).send({ error: 'not_found' });
      });

      r.post<{ Params: { ticker: string } }>('/positions/:ticker/close', async (req, reply) => {
        const ticker = Ticker.safeParse(req.params.ticker);
        if (!ticker.success) return reply.code(404).send({ error: 'not_found' });
        const order = await repo.closePosition(req.userId, ticker.data);
        return order ? reply.code(201).send(order) : reply.code(404).send({ error: 'not_found' });
      });

      r.post('/reset', async (req, reply) => {
        const body = ResetAccount.safeParse(req.body ?? {});
        if (!body.success) return reply.code(400).send(bad(z.prettifyError(body.error)));
        return repo.reset(req.userId, body.data.balance);
      });

      r.get('/stream', (req, reply) =>
        serveUserEvents(req, reply, {
          stream: deps.stream,
          userId: req.userId,
          event: 'paper',
          webOrigin: deps.webOrigin,
        }),
      );
    },
    { prefix: '/v1/paper' },
  );
}
