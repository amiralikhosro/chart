'use client';

import { useQuery } from '@tanstack/react-query';
import { HealthStatus } from '@repo/types';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export function ApiStatus() {
  const { data, isError } = useQuery({
    queryKey: ['health'],
    queryFn: async () => HealthStatus.parse(await (await fetch(`${API_URL}/health`)).json()),
    refetchInterval: 15_000,
  });
  const state = isError ? 'offline' : (data?.status ?? 'checking');
  const color = state === 'ok' ? 'bg-up' : state === 'checking' ? 'bg-fg-muted' : 'bg-down';
  return (
    <span
      className="flex items-center gap-1.5 text-xs text-fg-muted"
      title={JSON.stringify(data?.checks ?? {})}
    >
      <span className={`size-2 rounded-full ${color}`} aria-hidden />
      API {state}
    </span>
  );
}
