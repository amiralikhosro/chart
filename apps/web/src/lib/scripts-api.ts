import { z } from 'zod';
import { ScriptRecord, type SaveScript } from '@repo/types';
import { API_URL } from './config';

async function call<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}/v1/scripts${path}`, {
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

const List = z.object({ scripts: z.array(ScriptRecord) });

export const scriptsApi = {
  mine: () => call('/mine', List).then((r) => r.scripts),
  library: (q = '') => call(`/public?${new URLSearchParams({ q })}`, List).then((r) => r.scripts),
  create: (s: SaveScript) =>
    call('/mine', ScriptRecord, { method: 'POST', body: JSON.stringify(s) }),
  update: (id: string, s: SaveScript) =>
    call(`/mine/${id}`, ScriptRecord, { method: 'PUT', body: JSON.stringify(s) }),
  remove: (id: string) => call(`/mine/${id}`, z.undefined(), { method: 'DELETE' }),
};
