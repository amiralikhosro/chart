'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@repo/ui';
import { authClient } from '@/lib/auth-client';
import { layoutSync } from '@/lib/layout-sync';
import { disablePush } from '@/lib/push';
import { settingsSync } from '@/lib/settings-sync';
import { AuthDialog } from './auth-dialog';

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

  // The session refetches after auth calls (isPending again): keep the open dialog mounted
  // through that, or its step (e.g. "enter the code") would reset.
  if (isPending && !session && !dialog) return <span className="w-16" aria-hidden />;

  if (!session) {
    return (
      <>
        <Button variant="outline" onClick={() => setDialog(true)}>
          Sign in
        </Button>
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
        <div className="absolute right-0 top-10 z-40 w-60 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto max-md:max-h-[75dvh] max-md:overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-menu">
          <p className="truncate px-3 py-2 text-sm">
            <span className="block font-medium">{user.name}</span>
            <span className="text-fg-muted">{user.email}</span>
          </p>
          <button
            type="button"
            onClick={() =>
              // After sign-out neither can be done: save a change still waiting on its
              // debounce, and stop this browser from receiving this account's alerts.
              void Promise.allSettled([
                settingsSync.flush(),
                layoutSync.flush(),
                disablePush(),
              ]).then(() => authClient.signOut())
            }
            className="w-full rounded px-3 py-2 text-left text-sm hover:bg-surface-raised"
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
