import { drawingHistory } from './drawing-history';
import { stable } from './stable-json';
import { useWorkspace } from './store';

const KEY = 'workspace:v1';

/** What guests' tabs share. Charts stay per tab: two tabs may show two symbols. */
const SHARED = [
  'drawings',
  'watchlists',
  'theme',
  'timeZone',
  'seriesStyle',
  'gridLines',
  'savedColors',
  'toolPresets',
  'toolDefaultPresets',
  'favoriteTools',
] as const;

/**
 * Takes over what another tab of this browser stored. Every tab writes the whole workspace on
 * each change, so a tab that kept an older copy would erase the other's drawings with its next
 * write. Guests only: an account layout has its own versions (`layout-sync`), and a tab that
 * just signed out must not push its reset workspace into signed-in ones.
 */
export function adoptStored(json: string | null): void {
  const s = useWorkspace.getState();
  if (!json || !s.hydrated || s.layout) return;
  let stored: { state?: Record<string, unknown>; version?: number };
  try {
    stored = JSON.parse(json) as typeof stored;
  } catch {
    return;
  }
  const theirs = stored.state;
  // Another app version's shape: leave it until this tab reloads.
  if (!theirs || theirs.layout || stored.version !== useWorkspace.persist.getOptions().version)
    return;
  const mine = s as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const k of SHARED)
    if (theirs[k] !== undefined && stable(theirs[k]) !== stable(mine[k])) patch[k] = theirs[k];
  if (patch.drawings) {
    const next = patch.drawings as typeof s.drawings;
    // Undo steps recorded here would bring back lists without the other tab's drawings.
    for (const t of new Set([...Object.keys(next), ...Object.keys(s.drawings)]))
      if (stable(next[t]) !== stable(s.drawings[t])) drawingHistory.clear(t);
  }
  if (patch.watchlists) {
    const lists = patch.watchlists as typeof s.watchlists;
    const active = lists.find((w) => w.id === s.activeWatchlist) ?? lists[0];
    if (active) Object.assign(patch, { activeWatchlist: active.id, watchlist: active.symbols });
    else delete patch.watchlists;
  }
  // Nothing new: no write, so tabs never answer each other forever.
  if (Object.keys(patch).length) useWorkspace.setState(patch);
}

/** Follow the other tabs of this browser; returns the cleanup. */
export function startTabSync(): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) adoptStored(e.newValue);
  };
  // A frozen tab gets no storage events: catch up before the user edits anything.
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    try {
      adoptStored(localStorage.getItem(KEY));
    } catch {
      // Storage blocked: nothing is shared.
    }
  };
  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.removeEventListener('storage', onStorage);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
