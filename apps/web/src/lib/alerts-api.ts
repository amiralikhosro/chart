import { z } from 'zod';
import { Alert, AlertEvent, CreatedAlert, type CreateAlert } from '@repo/types';
import { API_URL } from './config';

/** Input shape (defaults may be omitted). */
export type NewAlert = z.input<typeof CreateAlert>;

async function call<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}/v1/alerts${path}`, {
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

export const alertsApi = {
  list: () => call('', z.object({ alerts: z.array(Alert) })).then((r) => r.alerts),
  create: (body: NewAlert) =>
    call('', CreatedAlert, { method: 'POST', body: JSON.stringify(body) }),
  update: (id: string, patch: Record<string, unknown>) =>
    call(`/${id}`, Alert, { method: 'PUT', body: JSON.stringify(patch) }),
  remove: (id: string) => call(`/${id}`, z.undefined(), { method: 'DELETE' }),
  events: (since?: string) =>
    call(
      `/events?limit=50${since ? `&since=${encodeURIComponent(since)}` : ''}`,
      z.object({ events: z.array(AlertEvent) }),
    ).then((r) => r.events),
  streamUrl: `${API_URL}/v1/alerts/stream`,
};
