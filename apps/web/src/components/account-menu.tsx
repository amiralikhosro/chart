'use client';

import { useEffect, useRef, useState } from 'react';
import { authClient } from '@/lib/auth-client';

export function AccountMenu() {
  const { data: session, isPending } = authClient.useSession();
  const [dialog, setDialog] = useState(false);
  const [menu, setMenu] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // Other places (empty states) can ask for the sign-in dialog.
  useEffect(() => {
    const open = () => setDialog(true);
    window.addEventListener('open-sign-in', open);
    return () => window.removeEventListener('open-sign-in', open);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setMenu(false);
    // Escape closes it too, wherever focus is.
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(false);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [menu]);

  if (isPending) return <span className="w-16" aria-hidden />;

  if (!session) {
    return (
      <>
        <button
          type="button"
          onClick={() => setDialog(true)}
          className="h-8 whitespace-nowrap rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90"
        >
          Sign in
        </button>
        {dialog && <AuthDialog onClose={() => setDialog(false)} />}
      </>
    );
  }

  const { user } = session;
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label={`Account: ${user.email}`}
        aria-expanded={menu}
        onClick={() => setMenu((m) => !m)}
        className="grid size-8 place-items-center rounded-full bg-surface-raised text-sm font-semibold uppercase text-fg hover:ring-2 hover:ring-accent"
      >
        {(user.name || user.email).slice(0, 1)}
      </button>
      {menu && (
        <div className="absolute right-0 top-10 z-40 w-60 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto max-md:max-h-[75dvh] max-md:overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-2xl">
          <p className="truncate px-3 py-2 text-sm">
            <span className="block font-medium">{user.name}</span>
            <span className="text-fg-muted">{user.email}</span>
          </p>
          <button
            type="button"
            onClick={() => void authClient.signOut()}
            className="w-full rounded px-3 py-1.5 text-left text-sm hover:bg-surface-raised"
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function AuthDialog({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (form: FormData) => {
    setBusy(true);
    setError(null);
    const email = String(form.get('email'));
    const password = String(form.get('password'));
    const res =
      mode === 'signin'
        ? await authClient.signIn.email({ email, password })
        : await authClient.signUp.email({
            email,
            password,
            name: String(form.get('name') || email.split('@')[0]),
          });
    setBusy(false);
    if (res.error) setError(res.error.message ?? 'Something went wrong');
    else onClose();
  };

  const input =
    'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm outline-none focus:border-accent';
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-label={mode === 'signin' ? 'Sign in' : 'Create account'}
        action={(f) => void submit(f)}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        className="w-[min(380px,92vw)] rounded-lg border border-border bg-surface p-5 shadow-2xl"
      >
        <h2 className="mb-1 text-lg font-semibold">
          {mode === 'signin' ? 'Sign in' : 'Create account'}
        </h2>
        <p className="mb-4 text-sm text-fg-muted">
          Your layouts, drawings and indicators sync to your account.
        </p>
        {mode === 'signup' && (
          <label className="mb-3 block text-sm">
            <span className="mb-1 block text-fg-muted">Name</span>
            <input name="name" autoComplete="name" className={input} />
          </label>
        )}
        <label className="mb-3 block text-sm">
          <span className="mb-1 block text-fg-muted">Email</span>
          <input
            name="email"
            type="email"
            required
            autoComplete="email"
            autoFocus
            className={input}
          />
        </label>
        <label className="mb-4 block text-sm">
          <span className="mb-1 block text-fg-muted">Password</span>
          <input
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            className={input}
          />
        </label>
        {error && (
          <p role="alert" className="mb-3 text-sm text-down">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="h-9 w-full rounded-md bg-accent text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:opacity-60"
        >
          {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
        </button>
        <p className="mt-3 text-center text-sm text-fg-muted">
          {mode === 'signin' ? 'New here?' : 'Have an account?'}{' '}
          <button
            type="button"
            onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}
            className="text-accent hover:underline"
          >
            {mode === 'signin' ? 'Create an account' : 'Sign in'}
          </button>
        </p>
      </form>
    </div>
  );
}
