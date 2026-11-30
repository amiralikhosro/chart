'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@repo/ui';
import { useModal } from '@/lib/use-modal';
import {
  describeCondition,
  Interval,
  lineLevelAt,
  type AlertCondition,
  type AlertLine,
} from '@repo/types';
import { alertsApi } from '@/lib/alerts-api';
import { authClient } from '@/lib/auth-client';
import { fetchQuotes } from '@/lib/api';
import { loadEngine } from '@/lib/engine';
import { symbolOf } from '@/lib/format';
import { ALERT_TEMPLATES, TEMPLATE_BY_ID, defaults } from '@/lib/indicator-alerts';
import { useToasts } from '@/lib/toasts';

type Mode = 'price' | 'indicator' | 'script' | 'line';

export interface LineDraft {
  line: AlertLine;
  drawingId: string;
  /** e.g. "Trend line". */
  label: string;
}

export interface ScriptDraft {
  name: string;
  source: string;
  inputs: number[];
}

/** A line level for display (null: the line doesn't reach now). */
const fmtLevel = (v: number | null) =>
  v === null ? 'not active' : v.toPrecision(v >= 1 ? 8 : 6).replace(/\.?0+$/, '');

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
  interval: chartInterval,
  script,
  line,
  onClose,
}: {
  ticker: string;
  initialPrice?: number;
  /** The chart's interval: the default for indicator/script alerts. */
  interval: Interval;
  /** Opened from the script editor: alert on one of its alert(…) conditions. */
  script?: ScriptDraft;
  /** Opened from a drawing: alert when price crosses the drawn line. */
  line?: LineDraft;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<Mode>(line ? 'line' : script ? 'script' : 'price');
  const [interval, setInterval] = useState<Interval>(chartInterval);
  const [templateId, setTemplateId] = useState(ALERT_TEMPLATES[0]!.id);
  const template = TEMPLATE_BY_ID.get(templateId)!;
  const [params, setParams] = useState<Record<string, number>>(() => defaults(template));
  const [variant, setVariant] = useState(template.variants[0]!.id);
  const [scriptAlerts, setScriptAlerts] = useState<string[] | null>(null);
  const [alertIndex, setAlertIndex] = useState(0);
  const [price, setPrice] = useState<number | ''>(initialPrice ?? '');
  const [condition, setCondition] = useState<AlertCondition>('crossing');
  const [frequency, setFrequency] = useState<'once' | 'every_time'>('once');
  const [message, setMessage] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
  useModal(dialogRef, onClose);
  const { data: session, isPending: sessionPending } = authClient.useSession();
  const signedOut = !sessionPending && !session;
  const qc = useQueryClient();

  // Prefill with the current price when no level was given.
  useEffect(() => {
    if (initialPrice !== undefined) return;
    void fetchQuotes([ticker]).then(([q]) => q && setPrice((p) => (p === '' ? q.price : p)));
  }, [ticker, initialPrice]);

  // The script's alert(…) conditions, from the same compiler the server runs.
  useEffect(() => {
    if (!script) return;
    void loadEngine().then((e) => {
      const r = JSON.parse(e.check_script(script.source)) as {
        ok: boolean;
        meta: { alerts: { message: string }[] } | null;
      };
      setScriptAlerts(r.ok && r.meta ? r.meta.alerts.map((a) => a.message) : []);
    });
  }, [script]);

  const pickTemplate = (id: string) => {
    const t = TEMPLATE_BY_ID.get(id)!;
    setTemplateId(id);
    setParams(defaults(t));
    setVariant(t.variants[0]!.id);
  };

  const submit = async () => {
    setError(null);
    if (mode === 'price' && (price === '' || !(price > 0)))
      return setError('Enter a price above 0');
    if (mode === 'script' && !scriptAlerts?.length)
      return setError('Add alert(condition, "message") to the script first');
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        void Notification.requestPermission(); // within the click: browsers require a gesture
      }
      const common = { ticker, frequency, message, webhookUrl: webhookUrl.trim() || null };
      let summary: string;
      let created;
      if (mode === 'line') {
        created = await alertsApi.create({
          ...common,
          kind: 'drawing',
          condition,
          line: line!.line,
          drawingId: line!.drawingId,
        });
        summary = `${describeCondition(condition)} the ${line!.label.toLowerCase()}`;
      } else if (mode === 'price') {
        created = await alertsApi.create({
          ...common,
          kind: 'price',
          condition,
          price: price as number,
        });
        summary = `${describeCondition(condition)} ${price}`;
      } else if (mode === 'indicator') {
        summary = template.describe(params, variant);
        created = await alertsApi.create({
          ...common,
          kind: 'script',
          interval,
          name: summary,
          source: template.source(params, variant),
          inputs: [],
          alertIndex: 0,
        });
      } else {
        summary = scriptAlerts![alertIndex]!;
        created = await alertsApi.create({
          ...common,
          kind: 'script',
          interval,
          name: script!.name,
          source: script!.source,
          inputs: script!.inputs,
          alertIndex,
        });
      }
      void qc.invalidateQueries({ queryKey: ['alerts'] });
      useToasts.getState().push({
        title: 'Alert created',
        body: `${symbolOf(ticker)} ${summary}${mode === 'price' || mode === 'line' ? '' : ` · ${interval}`}`,
        tone: 'info',
      });
      if (created.webhookUrl) setSecret(created.webhookSecret);
      else onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const field =
    'h-9 w-full rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent';
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Create alert"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="w-[min(400px,92vw)] rounded-lg border border-border bg-surface p-5 shadow-menu"
      >
        <h2 className="mb-4 text-lg font-semibold">Alert on {symbolOf(ticker)}</h2>
        {signedOut ? (
          <>
            <p className="mb-4 text-sm text-fg-muted">
              Alerts run on the server around the clock, so they belong to an account. Sign in (top
              right) to create one.
            </p>
            <Button variant="outline" className="w-full justify-center" onClick={onClose}>
              Close
            </Button>
          </>
        ) : secret ? (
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
            <Button className="w-full justify-center" onClick={onClose}>
              Done
            </Button>
          </>
        ) : (
          <>
            <div
              role="tablist"
              aria-label="Alert type"
              className="mb-3 flex gap-1 text-sm"
              onKeyDown={(e) => {
                // Arrow/Home/End move between the (roving-tabindex) tabs.
                const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')];
                const i = tabs.findIndex((t) => t === document.activeElement);
                if (i < 0) return;
                const next =
                  e.key === 'ArrowRight'
                    ? (i + 1) % tabs.length
                    : e.key === 'ArrowLeft'
                      ? (i - 1 + tabs.length) % tabs.length
                      : e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? tabs.length - 1
                          : -1;
                if (next < 0) return;
                e.preventDefault();
                tabs[next]!.focus();
                tabs[next]!.click();
              }}
            >
              {(
                [
                  ...(line ? ['line' as const] : []),
                  'price',
                  'indicator',
                  ...(script ? ['script' as const] : []),
                ] as Mode[]
              ).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={mode === m}
                  tabIndex={mode === m ? 0 : -1}
                  onClick={() => setMode(m)}
                  className={`h-8 flex-1 rounded-md px-2 capitalize ${mode === m ? 'bg-surface-raised text-fg' : 'text-fg-muted hover:text-fg'}`}
                >
                  {m}
                </button>
              ))}
            </div>
            {mode === 'line' && line && (
              <div className="mb-3 grid gap-2">
                <label className="text-sm">
                  <span className="mb-1 block text-fg-muted">When price</span>
                  <select
                    aria-label="Line condition"
                    value={condition}
                    onChange={(e) => setCondition(e.target.value as AlertCondition)}
                    className={field}
                  >
                    {CONDITIONS.map((c) => (
                      <option key={c} value={c}>
                        {describeCondition(c)} the {line.label.toLowerCase()}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-xs text-fg-muted" data-testid="line-summary">
                  The level follows the line: {fmtLevel(lineLevelAt(line.line, Date.now() / 1000))}{' '}
                  now
                  {line.line.extend === 'none' || line.line.extend === 'left'
                    ? `, until ${new Date(line.line.t2 * 1000).toLocaleString()} (the line's end)`
                    : ', and onward as drawn'}
                  . Checked live on the server, even when this tab is closed.
                </p>
              </div>
            )}
            {mode !== 'price' && mode !== 'line' && (
              <div className="mb-3 grid grid-cols-[1fr_6rem] gap-2">
                {mode === 'indicator' ? (
                  <label className="text-sm">
                    <span className="mb-1 block text-fg-muted">Indicator</span>
                    <select
                      aria-label="Indicator"
                      value={templateId}
                      onChange={(e) => pickTemplate(e.target.value)}
                      className={field}
                    >
                      {ALERT_TEMPLATES.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="text-sm">
                    <span className="mb-1 block text-fg-muted">Condition of {script?.name}</span>
                    <select
                      aria-label="Script condition"
                      value={alertIndex}
                      onChange={(e) => setAlertIndex(Number(e.target.value))}
                      className={field}
                      disabled={!scriptAlerts?.length}
                    >
                      {scriptAlerts?.length === 0 && <option>No alert(…) conditions</option>}
                      {scriptAlerts?.map((m, i) => (
                        <option key={i} value={i}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="text-sm">
                  <span className="mb-1 block text-fg-muted">On close of</span>
                  <select
                    aria-label="Interval"
                    value={interval}
                    onChange={(e) => setInterval(e.target.value as Interval)}
                    className={field}
                  >
                    {Interval.options.map((i) => (
                      <option key={i} value={i}>
                        {i}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {mode === 'indicator' && (
              <div className="mb-3 grid grid-cols-3 gap-2">
                <label className="col-span-3 text-sm">
                  <span className="sr-only">Direction</span>
                  <select
                    aria-label="Direction"
                    value={variant}
                    onChange={(e) => setVariant(e.target.value)}
                    className={field}
                  >
                    {template.variants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </label>
                {template.params.map((p) => (
                  <label key={p.key} className="text-sm">
                    <span className="mb-1 block text-fg-muted">{p.label}</span>
                    <input
                      type="number"
                      step="any"
                      min={p.min}
                      aria-label={p.label}
                      value={params[p.key]}
                      onChange={(e) =>
                        setParams((x) => ({ ...x, [p.key]: e.target.valueAsNumber || p.default }))
                      }
                      className={`${field} font-mono`}
                    />
                  </label>
                ))}
                <p className="col-span-3 text-xs text-fg-muted" data-testid="alert-summary">
                  {template.describe(params, variant)} — checked when each {interval} bar closes,
                  even when this tab is closed.
                </p>
              </div>
            )}
            <div className={`mb-3 grid grid-cols-2 gap-2 ${mode === 'price' ? '' : 'hidden'}`}>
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
                  value={price}
                  onChange={(e) =>
                    setPrice(Number.isNaN(e.target.valueAsNumber) ? '' : e.target.valueAsNumber)
                  }
                  className={`${field} font-mono`}
                  required={mode === 'price'}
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
                {mode === 'price'
                  ? 'Every time (at most once a minute)'
                  : 'Every time (once per bar)'}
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
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" className="px-4">
                Create
              </Button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
