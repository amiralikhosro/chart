'use client';

import { useEffect } from 'react';
import { authClient } from './auth-client';
import { layoutSync } from './layout-sync';
import { useWorkspace } from './store';

/**
 * Feeds the resolved session user to the layout controller. Only the user id matters:
 * session refetches (focus, polling) must not reload the layout over unsaved edits.
 */
export function useLayoutSync() {
  const { data: session, isPending } = authClient.useSession();
  const hydrated = useWorkspace((s) => s.hydrated);
  const userId = session?.user.id ?? null;
  const resolved = hydrated && (!isPending || userId !== null);

  useEffect(() => layoutSync.start(), []);
  useEffect(() => {
    if (resolved) void layoutSync.setUser(userId);
  }, [resolved, userId]);
}
