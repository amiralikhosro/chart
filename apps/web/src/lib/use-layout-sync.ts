'use client';

import { useEffect } from 'react';
import { authClient } from './auth-client';
import { layoutSync } from './layout-sync';
import { settingsSync } from './settings-sync';
import { useWorkspace } from './store';

/**
 * Feeds the resolved session user to the layout and settings controllers. Only the user id matters:
 * session refetches (focus, polling) must not reload the layout over unsaved edits.
 */
export function useLayoutSync() {
  const { data: session, isPending } = authClient.useSession();
  const hydrated = useWorkspace((s) => s.hydrated);
  const userId = session?.user.id ?? null;
  const resolved = hydrated && (!isPending || userId !== null);

  useEffect(() => {
    layoutSync.start();
    settingsSync.start();
  }, []);
  useEffect(() => {
    if (!resolved) return;
    void layoutSync.setUser(userId);
    void settingsSync.setUser(userId);
  }, [resolved, userId]);
}
