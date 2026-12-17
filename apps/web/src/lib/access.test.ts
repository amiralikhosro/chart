import { describe, expect, it } from 'vitest';
import { canUse, FEATURE_ACCESS, viewerOf } from './access';

describe('feature access', () => {
  it('tells members, guests and an unresolved session apart', () => {
    expect(viewerOf({ data: { user: {} }, isPending: false, error: null })).toBe('member');
    // A refetch keeps the member signed in.
    expect(viewerOf({ data: { user: {} }, isPending: true, error: null })).toBe('member');
    expect(viewerOf({ data: null, isPending: false, error: null })).toBe('guest');
    expect(viewerOf({ data: null, isPending: true, error: null })).toBe('unknown');
    // The API being down does not make anyone a guest.
    expect(viewerOf({ data: null, isPending: false, error: new Error('x') })).toBe('unknown');
  });

  it('opens account features to members only, and the others to everyone', () => {
    expect(canUse('replay', 'member')).toBe(true);
    expect(canUse('replay', 'guest')).toBe(false);
    expect(canUse('replay', 'unknown')).toBe(false);
    expect(canUse('replay', 'guest', { ...FEATURE_ACCESS, replay: 'everyone' })).toBe(true);
  });
});
