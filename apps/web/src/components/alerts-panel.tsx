'use client';

import { useQueryClient } from '@tanstack/react-query';
import { describeCondition, type Alert } from '@repo/types';
import { alertsApi } from '@/lib/alerts-api';
import { authClient } from '@/lib/auth-client';
import { symbolOf } from '@/lib/format';
import { useAlertList } from '@/lib/use-alerts';
import { useToasts } from '@/lib/toasts';
import { useWorkspace } from '@/lib/store';
import { PushToggle } from './push-toggle';

/** Why an alert didn't do its job, if it didn't. */
export function alertProblem(a: Alert, now = Date.now()): string | null {
  if (a.error) return a.error;
  const w = a.lastWebhook;
  if (!w || (w.status !== null && w.status >= 200 && w.status < 300)) return null;
  // Deliveries are tried for about half a minute before the result is known.
  if (w.status === null)
    return now - Date.parse(w.at) > 120_000 ? 'The last webhook was not delivered' : null;
  return w.status === 0
    ? 'The webhook address could not be reached'
    : `The webhook failed (HTTP ${w.status})`;
}

export function AlertsPanel({ onCreate }: { onCreate: () => void }) {
  const { data: session } = authClient.useSession();
  const alerts = useAlertList();
  const qc = useQueryClient();
  const setTicker = useWorkspace((s) => s.setTicker);
  const refresh = () => qc.invalidateQueries({ queryKey: ['alerts'] });

  if (!session) {
    return (
      <div className="flex flex-col items-start gap-3 p-4 text-sm text-fg-muted">
        <p>Alerts run 24/7 on the server, so they belong to an account.</p>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event('open-sign-in'))}
          className="h-8 rounded-md bg-accent px-3 font-medium text-accent-fg hover:bg-accent/90"
        >
          Sign in to create alerts
        </button>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-xs text-fg-muted">{alerts.data?.length ?? 0} alerts</span>
        <span className="ml-auto mr-1">
          <PushToggle />
        </span>
        <button
          type="button"
          onClick={onCreate}
          className="rounded px-2 text-sm text-accent hover:bg-surface-raised"
        >
          + New alert
        </button>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Alerts">
        {alerts.data?.map((a) => (
          <li key={a.id} className="group border-b border-border/60 px-3 py-2 text-sm">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setTicker(a.ticker)}
                className="font-medium hover:text-accent"
              >
                {symbolOf(a.ticker)}
              </button>
              <span className="text-fg-muted">
                {a.kind === 'drawing' ? (
                  <>
                    {describeCondition(a.condition!)}{' '}
                    <span className="text-fg">
                      {a.line?.extend === 'none' ? 'trend line' : 'line'}
                    </span>
                  </>
                ) : a.kind === 'script' ? (
                  <>
                    {a.scriptName}{' '}
                    <span className="rounded bg-surface-raised px-1 font-mono text-2xs">
                      {a.interval}
                    </span>
                  </>
                ) : (
                  <>
                    {describeCondition(a.condition!)}{' '}
                    <span className="font-mono text-fg">{a.price}</span>
                  </>
                )}
              </span>
              <span
                className={`ml-auto rounded px-1.5 text-2xs ${
                  a.error
                    ? 'bg-down/15 text-down'
                    : a.status === 'active'
                      ? 'bg-up/15 text-up'
                      : a.status === 'triggered'
                        ? 'bg-accent/15 text-accent'
                        : 'bg-surface-raised text-fg-muted'
                }`}
              >
                {a.error ? 'failed' : a.status}
              </span>
            </div>
            {alertProblem(a) && (
              <p className="mt-0.5 text-xs text-down" role="status">
                {alertProblem(a)}
              </p>
            )}
            {a.message && <p className="mt-0.5 truncate text-xs text-fg-muted">{a.message}</p>}
            <div className="mt-1 hidden gap-3 text-xs group-hover:flex">
              <button
                type="button"
                className="text-fg-muted hover:text-fg"
                onClick={() =>
                  void alertsApi
                    .update(a.id, { status: a.status === 'active' ? 'paused' : 'active' })
                    .catch((e: Error) =>
                      useToasts
                        .getState()
                        .push({ title: 'Alert not changed', body: e.message, tone: 'error' }),
                    )
                    .then(refresh)
                }
              >
                {a.status === 'active' ? 'Pause' : a.status === 'triggered' ? 'Re-arm' : 'Resume'}
              </button>
              <button
                type="button"
                className="text-fg-muted hover:text-down"
                onClick={() => void alertsApi.remove(a.id).then(refresh)}
              >
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
