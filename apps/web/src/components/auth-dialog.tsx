'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@repo/ui';
import { DEV_OTP, authClient, authErrorText, type AuthError } from '@/lib/auth-client';

type Step =
  | { kind: 'signin' }
  | { kind: 'signup' }
  | { kind: 'verify'; email: string }
  | { kind: 'forgot' }
  | { kind: 'reset'; email: string };

const RESEND_SECONDS = 30;
const input =
  'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm outline-none focus:border-accent aria-[invalid=true]:border-down';

/**
 * Sign in, create an account, verify the email with a 6-digit code and reset a forgotten
 * password, all in one dialog. Accounts get a session only after the code is entered.
 */
export function AuthDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'signin' });
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();

  const go = (next: Step) => {
    setError(null);
    setNotice(null);
    setStep(next);
  };

  /** Runs a request; returns its data, or null after showing the error. */
  const run = async <T,>(call: () => Promise<{ data: T | null; error: AuthError | null }>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await call();
      if (res.error) {
        setError(authErrorText(res.error));
        return { data: null, error: res.error };
      }
      return { data: res.data, error: null };
    } catch {
      setError("Can't reach the server. Check your connection and try again.");
      return { data: null, error: { code: 'NETWORK' } };
    } finally {
      setBusy(false);
    }
  };

  const signIn = async (f: FormData) => {
    const mail = String(f.get('email')).trim();
    const password = String(f.get('password'));
    setEmail(mail);
    const res = await run(() => authClient.signIn.email({ email: mail, password }));
    if (res.error?.code === 'EMAIL_NOT_VERIFIED') {
      // The server just mailed a fresh code.
      go({ kind: 'verify', email: mail });
      setNotice('Verify your email to finish signing in. We sent you a new code.');
    } else if (!res.error) onClose();
  };

  const signUp = async (f: FormData) => {
    const mail = String(f.get('email')).trim();
    const password = String(f.get('password'));
    const name = String(f.get('name') ?? '').trim() || mail.split('@')[0]!;
    setEmail(mail);
    const res = await run(() => authClient.signUp.email({ email: mail, password, name }));
    if (!res.error) go({ kind: 'verify', email: mail });
  };

  const verify = async (otp: string, s: Extract<Step, { kind: 'verify' }>) => {
    const res = await run(() => authClient.emailOtp.verifyEmail({ email: s.email, otp }));
    if (!res.error) onClose(); // verification signs in
  };

  const forgot = async (f: FormData) => {
    const mail = String(f.get('email')).trim();
    setEmail(mail);
    const res = await run(() => authClient.emailOtp.requestPasswordReset({ email: mail }));
    if (!res.error) go({ kind: 'reset', email: mail });
  };

  const reset = async (f: FormData, s: Extract<Step, { kind: 'reset' }>) => {
    const otp = String(f.get('otp')).trim();
    const password = String(f.get('password'));
    const res = await run(() =>
      authClient.emailOtp.resetPassword({ email: s.email, otp, password }),
    );
    if (res.error) return;
    const signed = await run(() => authClient.signIn.email({ email: s.email, password }));
    if (!signed.error) onClose();
    else if (signed.error.code === 'EMAIL_NOT_VERIFIED') go({ kind: 'verify', email: s.email });
  };

  const resend = async (to: string, kind: 'email-verification' | 'forget-password') => {
    const res = await run(() =>
      kind === 'forget-password'
        ? authClient.emailOtp.requestPasswordReset({ email: to })
        : authClient.emailOtp.sendVerificationOtp({ email: to, type: kind }),
    );
    if (!res.error) setNotice(`We sent a new code to ${to}.`);
    return !res.error;
  };

  const title = {
    signin: 'Sign in',
    signup: 'Create account',
    verify: 'Check your email',
    forgot: 'Reset your password',
    reset: 'Choose a new password',
  }[step.kind];

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-3"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        className="relative w-[min(380px,100%)] rounded-lg border border-border bg-surface p-5 shadow-menu"
      >
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="absolute right-3 top-3 grid size-7 place-items-center rounded text-fg-muted hover:bg-surface-raised hover:text-fg"
        >
          <svg viewBox="0 0 16 16" className="size-4" aria-hidden>
            <path
              d="M4 4l8 8M12 4l-8 8"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <h2 id={titleId} className="mb-1 pr-8 text-lg font-semibold">
          {title}
        </h2>

        {step.kind === 'signin' && (
          <form action={(f) => void signIn(f)}>
            <Lead>
              Adds alerts, paper trading, scripts, bar replay and multi-chart layouts, and syncs
              your work to your account.
            </Lead>
            <EmailField value={email} onChange={setEmail} />
            <PasswordField
              label="Password"
              autoComplete="current-password"
              aside={
                <button
                  type="button"
                  onClick={() => go({ kind: 'forgot' })}
                  className="text-xs text-accent hover:underline"
                >
                  Forgot password?
                </button>
              }
            />
            <Messages error={error} notice={notice} />
            <Button type="submit" disabled={busy} className="h-9 w-full">
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
            <Switch
              prompt="New here?"
              action="Create an account"
              onClick={() => go({ kind: 'signup' })}
            />
          </form>
        )}

        {step.kind === 'signup' && (
          <form action={(f) => void signUp(f)}>
            <Lead>We&apos;ll email you a 6-digit code to confirm your address.</Lead>
            <Field label="Name">
              {({ id }) => (
                <input id={id} name="name" autoComplete="name" maxLength={64} className={input} />
              )}
            </Field>
            <EmailField value={email} onChange={setEmail} />
            <PasswordField
              label="Password"
              autoComplete="new-password"
              hint="At least 8 characters."
            />
            <Messages error={error} notice={notice} />
            <Button type="submit" disabled={busy} className="h-9 w-full">
              {busy ? 'Creating account…' : 'Create account'}
            </Button>
            <Switch
              prompt="Have an account?"
              action="Sign in"
              onClick={() => go({ kind: 'signin' })}
            />
          </form>
        )}

        {step.kind === 'verify' && (
          <CodeStep
            email={step.email}
            busy={busy}
            error={error}
            notice={notice}
            submitLabel={busy ? 'Verifying…' : 'Verify email'}
            onSubmit={(otp) => void verify(otp, step)}
            onResend={() => resend(step.email, 'email-verification')}
            onBack={() => go({ kind: 'signin' })}
          />
        )}

        {step.kind === 'forgot' && (
          <form action={(f) => void forgot(f)}>
            <Lead>
              Enter your account&apos;s email and we&apos;ll send you a code to reset your password.
            </Lead>
            <EmailField value={email} onChange={setEmail} />
            <Messages error={error} notice={notice} />
            <Button type="submit" disabled={busy} className="h-9 w-full">
              {busy ? 'Sending…' : 'Send code'}
            </Button>
            <Switch
              prompt="Remembered it?"
              action="Sign in"
              onClick={() => go({ kind: 'signin' })}
            />
          </form>
        )}

        {step.kind === 'reset' && (
          <form action={(f) => void reset(f, step)}>
            <Lead>
              If an account uses <b className="text-fg">{step.email}</b>, we sent it a 6-digit code.
            </Lead>
            <DevHint />
            <Field label="Code">{({ id }) => <CodeInput id={id} autoFocus />}</Field>
            <PasswordField
              label="New password"
              autoComplete="new-password"
              hint="At least 8 characters."
            />
            <Messages error={error} notice={notice} />
            <Button type="submit" disabled={busy} className="h-9 w-full">
              {busy ? 'Saving…' : 'Set password and sign in'}
            </Button>
            <Resend onResend={() => resend(step.email, 'forget-password')} disabled={busy} />
            <Switch prompt="" action="Back to sign in" onClick={() => go({ kind: 'signin' })} />
          </form>
        )}
      </div>
    </div>
  );
}

function CodeStep(props: {
  email: string;
  busy: boolean;
  error: string | null;
  notice: string | null;
  submitLabel: string;
  onSubmit: (otp: string) => void;
  onResend: () => Promise<boolean>;
  onBack: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  return (
    <form ref={form} action={(f) => props.onSubmit(String(f.get('otp')).trim())}>
      <Lead>
        We sent a 6-digit code to <b className="text-fg">{props.email}</b>. Enter it to finish.
      </Lead>
      <DevHint />
      <Field label="Code">
        {/* A full code submits on its own (typed or pasted). */}
        {({ id }) => (
          <CodeInput
            id={id}
            autoFocus
            onComplete={() => !props.busy && form.current?.requestSubmit()}
          />
        )}
      </Field>
      <Messages error={props.error} notice={props.notice} />
      <Button type="submit" disabled={props.busy} className="h-9 w-full">
        {props.submitLabel}
      </Button>
      <Resend onResend={props.onResend} disabled={props.busy} />
      <Switch prompt="Wrong address?" action="Start over" onClick={props.onBack} />
    </form>
  );
}

function CodeInput(props: { id: string; autoFocus?: boolean; onComplete?: () => void }) {
  const { autoFocus, onComplete } = props;
  return (
    <input
      id={props.id}
      name="otp"
      required
      autoFocus={autoFocus}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      maxLength={6}
      title="The 6-digit code from the email"
      placeholder="••••••"
      onChange={(e) => {
        const digits = e.currentTarget.value.replace(/\D/g, '').slice(0, 6);
        if (digits !== e.currentTarget.value) e.currentTarget.value = digits;
        if (digits.length === 6) onComplete?.();
      }}
      className={`${input} text-center font-mono text-lg tracking-[0.5em]`}
    />
  );
}

/** "Resend code", with a cooldown so people don't hammer the mail rate limit. */
function Resend({ onResend, disabled }: { onResend: () => Promise<boolean>; disabled: boolean }) {
  const [wait, setWait] = useState(RESEND_SECONDS);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  return (
    <p className="mt-3 text-center text-sm text-fg-muted">
      Didn&apos;t get it? Check spam, or{' '}
      {wait > 0 ? (
        <span>resend in {wait}s</span>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => void onResend().then((ok) => ok && setWait(RESEND_SECONDS))}
          className="text-accent hover:underline disabled:opacity-50"
        >
          resend the code
        </button>
      )}
    </p>
  );
}

function DevHint() {
  if (!DEV_OTP) return null;
  return (
    <p className="mb-3 rounded-md border border-dashed border-border px-3 py-2 text-xs text-fg-muted">
      Development: no email is sent. Use code <b className="font-mono text-fg">{DEV_OTP}</b>.
    </p>
  );
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="mb-4 text-sm text-fg-muted">{children}</p>;
}

/** A labelled control: `children` gets the id (and the hint's id for aria-describedby). */
function Field(props: {
  label: string;
  aside?: ReactNode;
  hint?: string;
  children: (ids: { id: string; hintId: string | undefined }) => ReactNode;
}) {
  const id = useId();
  const hintId = props.hint ? `${id}-hint` : undefined;
  return (
    <div className="mb-3 text-sm">
      <span className="mb-1 flex items-baseline justify-between">
        <label htmlFor={id} className="text-fg-muted">
          {props.label}
        </label>
        {props.aside}
      </span>
      {props.children({ id, hintId })}
      {props.hint && (
        <span id={hintId} className="mt-1 block text-xs text-fg-muted">
          {props.hint}
        </span>
      )}
    </div>
  );
}

function EmailField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Email">
      {({ id }) => (
        <input
          id={id}
          name="email"
          type="email"
          required
          autoComplete="email"
          autoFocus={!value}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={input}
        />
      )}
    </Field>
  );
}

function PasswordField(props: {
  label: string;
  autoComplete: string;
  hint?: string;
  aside?: ReactNode;
}) {
  const [show, setShow] = useState(false);
  return (
    <Field label={props.label} aside={props.aside} hint={props.hint}>
      {({ id, hintId }) => (
        <span className="relative block">
          <input
            id={id}
            aria-describedby={hintId}
            name="password"
            type={show ? 'text' : 'password'}
            required
            minLength={8}
            maxLength={128}
            autoComplete={props.autoComplete}
            className={`${input} pr-14`}
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? 'Hide password' : 'Show password'}
            aria-pressed={show}
            className="absolute inset-y-0 right-0 px-3 text-xs text-fg-muted hover:text-fg"
          >
            {show ? 'Hide' : 'Show'}
          </button>
        </span>
      )}
    </Field>
  );
}

function Messages({ error, notice }: { error: string | null; notice: string | null }) {
  return (
    <div aria-live="polite">
      {error && (
        <p role="alert" className="mb-3 text-sm text-down">
          {error}
        </p>
      )}
      {notice && !error && <p className="mb-3 text-sm text-fg-muted">{notice}</p>}
    </div>
  );
}

function Switch({
  prompt,
  action,
  onClick,
}: {
  prompt: string;
  action: string;
  onClick: () => void;
}) {
  return (
    <p className="mt-3 text-center text-sm text-fg-muted">
      {prompt}{' '}
      <button type="button" onClick={onClick} className="text-accent hover:underline">
        {action}
      </button>
    </p>
  );
}
