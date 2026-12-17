import { authClient } from './auth-client';

/** Who may use each feature. Move one between 'account' and 'everyone' to change the split. */
export const FEATURE_ACCESS = {
  alerts: 'account',
  paperTrading: 'account',
  /** Script editor, script library and strategy tester. */
  scripts: 'account',
  replay: 'account',
  /** More than one chart, and the second timeframe. */
  multiChart: 'account',
} as const satisfies Record<string, 'account' | 'everyone'>;

export type Feature = keyof typeof FEATURE_ACCESS;

/** 'unknown': the session is still loading, or the API can't be reached. */
export type Viewer = 'member' | 'guest' | 'unknown';

export function viewerOf(s: { data: unknown; isPending: boolean; error: unknown }): Viewer {
  if (s.data) return 'member';
  return s.isPending || s.error ? 'unknown' : 'guest';
}

export function canUse(
  feature: Feature,
  viewer: Viewer,
  access: Record<Feature, 'account' | 'everyone'> = FEATURE_ACCESS,
): boolean {
  return access[feature] === 'everyone' || viewer === 'member';
}

/**
 * What the current visitor sees. This only hides UI: anything stored on the server (alerts,
 * paper trading, saved scripts, layouts) is protected by the API itself.
 */
export function useAccess() {
  const viewer = viewerOf(authClient.useSession());
  return { viewer, can: (feature: Feature) => canUse(feature, viewer) };
}
