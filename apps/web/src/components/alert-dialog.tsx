'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { describeCondition, type AlertCondition } from '@repo/types';
import { alertsApi } from '@/lib/alerts-api';
import { fetchQuotes } from '@/lib/api';
import { symbolOf } from '@/lib/format';
import { useToasts } from '@/lib/toasts';

const CONDITIONS: AlertCondition[] = [
  'crossing',
  'crossing_up',
  'crossing_down',
  'greater_than',
  'less_than',
];

export function AlertDialog({
  ticker,
  initialPrice,
  onClose,
}: {
  ticker: string;
  initialPrice?: number;
  onClose: () => void;
}) {
  const [price, setPrice] = useState<number | ''>(initialPrice ?? '');
  const [condition, setCondition] = useState<AlertCondition>('crossing');
  const [frequency, setFrequency] = useState<'once' | 'every_time'>('once');
  const [message, setMessage] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const qc = useQueryClient();

  // Prefill with the current price when no level was given.
  useEffect(() => {
    if (initialPrice !== undefined) return;
    void fetchQuotes([ticker]).then(([q]) => q && setPrice((p) => (p === '' ? q.price : p)));
  }, [ticker, initialPrice]);

  const submit = async () => {
    setError(null);
    if (price === '' || !(price > 0)) return setError('Enter a price above 0');
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        void Notification.requestPermission(); // within the click: browsers require a gesture
      }
      const created = await alertsApi.create({
        ticker,
        condition,
        price,
        frequency,
        message,
        webhookUrl: webhookUrl.trim() || null,
      });
      void qc.invalidateQueries({ queryKey: ['alerts'] });
      useToasts.getState().push({
        title: 'Alert created',
        body: `${symbolOf(ticker)} ${describeCondition(condition)} ${price}`,
        tone: 'info',
      });
      if (created.webhookUrl) setSecret(created.webhookSecret);
      else onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const field =
    'h-8 w-full rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent';
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-label="Create alert"
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="w-[min(400px,92vw)] rounded-lg border border-border bg-surface p-5 shadow-2xl"
      >
        <h2 className="mb-4 text-lg font-semibold">Alert on {symbolOf(ticker)}</h2>
        {secret ? (
          <>
            <p className="mb-2 text-sm">
              Webhook deliveries are signed. Verify <code>X-Signature</code> ={' '}
              <code>sha256=HMAC(secret, timestamp + &quot;.&quot; + body)</code> with this secret —
              it is shown only once:
            </p>
            <code
              className="mb-4 block break-all rounded bg-bg p-2 text-xs"
              data-testid="webhook-secret"
            >
              {secret}
            </code>
            <button
              type="button"
              onClick={onClose}
              className="h-9 w-full rounded-md bg-accent text-sm font-medium text-accent-fg"
            >
              Done
            </button>
          </>
        ) : (
          <>
            <div className="mb-3 grid grid-cols-2 gap-2">
              <label className="text-sm">
                <span className="mb-1 block text-fg-muted">Condition</span>
                <select
                  value={condition}
                  onChange={(e) => setCondition(e.target.value as AlertCondition)}
                  className={field}
                >
                  {CONDITIONS.map((c) => (
                    <option key={c} value={c}>
                      {describeCondition(c)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                <span className="mb-1 block text-fg-muted">Price</span>
                <input
                  type="number"
                  step="any"
                  min="0"
                  required
                  value={price}
                  onChange={(e) =>
                    setPrice(Number.isNaN(e.target.valueAsNumber) ? '' : e.target.valueAsNumber)
                  }
                  className={`${field} font-mono`}
                  autoFocus
                />
              </label>
            </div>
            <fieldset className="mb-3 text-sm">
              <legend className="mb-1 text-fg-muted">Trigger</legend>
              <label className="mr-4 inline-flex items-center gap-1.5">
                <input
                  type="radio"
                  checked={frequency === 'once'}
                  onChange={() => setFrequency('once')}
                />{' '}
                Once
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="radio"
                  checked={frequency === 'every_time'}
                  onChange={() => setFrequency('every_time')}
                />{' '}
                Every time (at most once a minute)
              </label>
            </fieldset>
            <label className="mb-3 block text-sm">
              <span className="mb-1 block text-fg-muted">Message (optional)</span>
              <input
                value={message}
                maxLength={280}
                onChange={(e) => setMessage(e.target.value)}
                className={field}
              />
            </label>
            <label className="mb-4 block text-sm">
              <span className="mb-1 block text-fg-muted">Webhook URL (optional)</span>
              <input
                type="url"
                placeholder="https://example.com/hook"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                className={field}
              />
            </label>
            {error && (
              <p role="alert" className="mb-3 text-sm text-down">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-9 rounded-md px-3 text-sm text-fg-muted hover:bg-surface-raised"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-9 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent/90"
              >
                Create
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
