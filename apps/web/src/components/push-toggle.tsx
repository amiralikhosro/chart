'use client';

import { useEffect, useState } from 'react';
import { disablePush, enablePush, pushState, type PushState } from '@/lib/push';

const LABEL: Record<PushState, string> = {
  unsupported: 'Push not supported here',
  unavailable: 'Push not configured',
  denied: 'Notifications blocked',
  off: 'Push off',
  on: 'Push on',
};

const HINT: Record<PushState, string> = {
  unsupported: 'This browser (or an insecure page) has no Web Push.',
  unavailable: 'The server has no VAPID key (pnpm vapid).',
  denied: 'Allow notifications for this site in the browser settings.',
  off: 'Get alerts on this device even when the app is closed.',
  on: 'Alerts reach this device even when the app is closed. Click to turn off.',
};

/** Web Push on/off for this browser (alerts arrive when the app is closed). */
export function PushToggle() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void pushState()
      .then(setState)
      .catch(() => setState('unsupported'));
  }, []);

  if (!state) return null;
  const actionable = state === 'on' || state === 'off';
  return (
    <span className="flex items-center gap-1">
      <button
        type="button"
        aria-pressed={state === 'on'}
        aria-label={`Push notifications: ${LABEL[state]}`}
        disabled={!actionable || busy}
        title={error ?? HINT[state]}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            setState(state === 'on' ? await disablePush() : await enablePush());
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
        className={`rounded px-1.5 py-0.5 text-xs ${
          state === 'on'
            ? 'bg-up/15 text-up'
            : actionable
              ? 'text-fg-muted hover:bg-surface-raised hover:text-fg'
              : 'text-fg-muted opacity-70'
        }`}
      >
        {busy ? '…' : LABEL[state]}
      </button>
      {error && (
        <span role="alert" className="text-xs text-down">
          {error}
        </span>
      )}
    </span>
  );
}
