import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BarsQuery } from '@repo/types';
import type { MarketRepo } from '../market/repo';

const SymbolsQuery = z.object({
  q: z.string().trim().max(32).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const QuotesQuery = z.object({
  tickers: z
    .string()
    .transform((s) => [
      ...new Set(
        s
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    ])
    .pipe(z.array(z.string()).max(100)),
});

function badRequest(error: z.ZodError) {
  return { error: 'bad_request', message: z.prettifyError(error) };
}

export function marketRoutes(
  app: FastifyInstance,
  repo: MarketRepo,
  now = () => Date.now() / 1000,
) {
  app.get('/v1/symbols', async (req, reply) => {
    const parsed = SymbolsQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send(badRequest(parsed.error));
    reply.header('cache-control', 'public, max-age=60');
    return { symbols: await repo.searchSymbols(parsed.data.q, parsed.data.limit) };
  });

  app.get('/v1/bars', async (req, reply) => {
    const parsed = BarsQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send(badRequest(parsed.error));
    const res = await repo.bars(parsed.data, Math.floor(now()));
    if (!res) return reply.code(404).send({ error: 'not_found', message: 'Unknown ticker' });
    // History pages are immutable; the newest page changes every tick.
    reply.header('cache-control', parsed.data.to ? 'public, max-age=300' : 'no-store');
    return res;
  });

  app.get('/v1/quotes', async (req, reply) => {
    const parsed = QuotesQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send(badRequest(parsed.error));
    reply.header('cache-control', 'no-store');
    return { quotes: await repo.quotes(parsed.data.tickers) };
  });
}
