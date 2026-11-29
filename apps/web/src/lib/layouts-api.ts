import { z } from 'zod';
import { Layout, LayoutSummary, type LayoutState } from '@repo/types';
import { API_URL } from './config';

export class LayoutHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}/v1/layouts${path}`, {
    ...init,
    credentials: 'include',
    headers: init.body ? { 'content-type': 'application/json' } : {},
  });
  if (!res.ok)
    throw new LayoutHttpError(
      res.status,
      `${init.method ?? 'GET'} /v1/layouts${path} → ${res.status}`,
    );
  return schema.parse(res.status === 204 ? undefined : await res.json());
}

export const layoutsApi = {
  list: () => call('', z.object({ layouts: z.array(LayoutSummary) })).then((r) => r.layouts),
  get: (id: string) => call(`/${id}`, Layout),
  create: (name: string, state: LayoutState) =>
    call('', Layout, { method: 'POST', body: JSON.stringify({ name, state }) }),
  bootstrap: (name: string, state: LayoutState) =>
    call('/bootstrap', z.object({ created: z.boolean(), layouts: z.array(LayoutSummary) }), {
      method: 'POST',
      body: JSON.stringify({ name, state }),
    }),
  rename: (id: string, name: string, version: number) => update(id, { name, version }),
  save: (id: string, state: LayoutState, version: number) => update(id, { state, version }),
  remove: (id: string) => call(`/${id}`, z.undefined(), { method: 'DELETE' }),
};

/** PUT with optimistic concurrency: a 409 returns the server's current copy. */
async function update(
  id: string,
  body: { name?: string; state?: LayoutState; version: number },
): Promise<{ ok: Layout } | { conflict: Layout }> {
  const res = await fetch(`${API_URL}/v1/layouts/${id}`, {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 409) return { conflict: Layout.parse((await res.json()).current) };
  if (!res.ok) throw new LayoutHttpError(res.status, `PUT /v1/layouts/${id} → ${res.status}`);
  return { ok: Layout.parse(await res.json()) };
}
