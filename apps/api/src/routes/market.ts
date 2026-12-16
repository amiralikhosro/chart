import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BarsQuery, ScreenerQuery } from '@repo/types';
import type { MarketRepo } from '../market/repo';

const TickerParam = z
  .string()
  .max(40)
  .regex(/^[A-Z0-9_]+:[A-Z0-9._-]+$/);

const SymbolsQuery = z.object({
  q: z.string().trim().max(32).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /** Only this exchange (e.g. `OKX`). */
  exchange: z
    .string()
    .regex(/^[A-Z0-9_]{2,20}$/)
    .optional(),
  /** Same market filter as the screener. */
  market: ScreenerQuery.shape.market,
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
    const { q, limit, exchange, market } = parsed.data;
    return { symbols: await repo.searchSymbols(q, limit, exchange, market) };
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

  app.get('/v1/screener', async (req, reply) => {
    const parsed = ScreenerQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send(badRequest(parsed.error));
    // Stats are rewritten every few seconds; a short shared cache absorbs polling.
    reply.header('cache-control', 'public, max-age=5');
    return repo.screener(parsed.data);
  });

  app.get<{ Params: { ticker: string } }>('/v1/symbols/:ticker/overview', async (req, reply) => {
    const ticker = TickerParam.safeParse(req.params.ticker);
    if (!ticker.success) return reply.code(400).send(badRequest(ticker.error));
    const res = await repo.overview(ticker.data);
    if (!res) return reply.code(404).send({ error: 'not_found', message: 'Unknown ticker' });
    reply.header('cache-control', 'public, max-age=10');
    return res;
  });

  app.get('/v1/depth', async (req, reply) => {
    const ticker = TickerParam.safeParse((req.query as { ticker?: string }).ticker);
    if (!ticker.success) return reply.code(400).send(badRequest(ticker.error));
    try {
      const book = await repo.depth(ticker.data);
      if (!book) return reply.code(404).send({ error: 'not_found', message: 'No order book' });
      reply.header('cache-control', 'no-store');
      return book;
    } catch {
      return reply.code(502).send({ error: 'upstream', message: 'Order book unavailable' });
    }
  });

  app.get('/v1/exchanges', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return { exchanges: await repo.exchanges() };
  });

  app.get('/v1/quotes', async (req, reply) => {
    const parsed = QuotesQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send(badRequest(parsed.error));
    reply.header('cache-control', 'no-store');
    return { quotes: await repo.quotes(parsed.data.tickers) };
  });
}
