import { z } from 'zod';
import { PaperOrder, PaperState, type ModifyOrder, type PlaceOrder } from '@repo/types';
import { API_URL } from './config';

async function call<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}/v1/paper${path}`, {
    ...init,
    credentials: 'include',
    headers: init.body ? { 'content-type': 'application/json' } : {},
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `Request failed (${res.status})`);
  }
  return schema.parse(res.status === 204 ? undefined : await res.json());
}

const json = (body: unknown) => ({ body: JSON.stringify(body) });

export const paperApi = {
  state: () => call('', PaperState),
  place: (o: PlaceOrder) => call('/orders', PaperOrder, { method: 'POST', ...json(o) }),
  modify: (id: string, m: ModifyOrder) =>
    call(`/orders/${id}`, PaperOrder, { method: 'PATCH', ...json(m) }),
  cancel: (id: string) => call(`/orders/${id}`, z.undefined(), { method: 'DELETE' }),
  close: (ticker: string) =>
    call(`/positions/${encodeURIComponent(ticker)}/close`, PaperOrder, {
      method: 'POST',
      ...json({}),
    }),
  reset: (balance: number) => call('/reset', PaperState, { method: 'POST', ...json({ balance }) }),
  streamUrl: `${API_URL}/v1/paper/stream`,
};
