import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, mergeOnSignIn, rebase, same, type Settings } from './user-settings';

const preset = (id: string, name: string) => ({
  id,
  name,
  style: { color: '#fff', width: 1 as const, dash: 'solid' as const },
  options: {},
});
const local = (over: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...over });

describe('mergeOnSignIn', () => {
  it('a new account takes everything set on this device', () => {
    const mine = local({ theme: 'light', favoriteTools: ['fib'] });
    expect(mergeOnSignIn(mine, null)).toEqual(mine);
  });

  it('what was changed here wins; untouched settings come from the account', () => {
    const merged = mergeOnSignIn(local({ timeZone: 'Asia/Dubai' }), {
      theme: 'light',
      timeZone: 'UTC',
      gridLines: { vert: false, horz: true },
    });
    expect(merged.timeZone).toBe('Asia/Dubai');
    expect(merged.theme).toBe('light');
    expect(merged.gridLines).toEqual({ vert: false, horz: true });
  });

  it('merges lists from both sides', () => {
    const merged = mergeOnSignIn(
      local({
        savedColors: ['#111111'],
        favoriteTools: ['ray', 'fib'],
        toolPresets: { fib: [preset('p2', 'Mine'), preset('p9', 'Same name')] },
        toolDefaultPresets: { fib: 'p2' },
        screens: [{ name: 'Gainers', query: 'sort=change', columns: ['name'] }],
      }),
      {
        savedColors: ['#222222', '#111111'],
        favoriteTools: ['fib', 'brush'],
        toolPresets: { fib: [preset('p1', 'Theirs'), preset('p3', 'Same name')] },
        toolDefaultPresets: { fib: 'p1', ray: 'gone' },
        screens: [{ name: 'Old', query: 'x=1', columns: ['name'] }],
      },
    );
    expect(merged.savedColors).toEqual(['#111111', '#222222']);
    expect(merged.favoriteTools).toEqual(['fib', 'brush', 'ray']);
    expect(merged.toolPresets.fib!.map((p) => p.name)).toEqual(['Theirs', 'Same name', 'Mine']);
    // This device's default wins; defaults pointing at missing templates are dropped.
    expect(merged.toolDefaultPresets).toEqual({ fib: 'p2' });
    expect(merged.screens.map((s) => s.name)).toEqual(['Gainers', 'Old']);
  });

  it('signing in on an untouched device changes nothing on the account', () => {
    const account = { ...DEFAULT_SETTINGS, theme: 'light' as const, savedColors: ['#abcdef'] };
    expect(same(mergeOnSignIn(DEFAULT_SETTINGS, account), account)).toBe(true);
  });
});

describe('rebase', () => {
  it('a stale tab changing favorites keeps the templates saved elsewhere', () => {
    const base = local({});
    const server = local({
      toolPresets: { 'trend-line': [preset('a', 'Red')] },
      toolDefaultPresets: { 'trend-line': 'a' },
    });
    const stale = local({ favoriteTools: ['fib-retracement'] });
    const next = rebase(stale, base, server);
    expect(next.favoriteTools).toEqual(['fib-retracement']);
    expect(next.toolPresets).toEqual(server.toolPresets);
    expect(next.toolDefaultPresets).toEqual({ 'trend-line': 'a' });
  });

  it('merges templates per tool and keeps deletions made here', () => {
    const base = local({
      toolPresets: { 'trend-line': [preset('a', 'A')], ray: [preset('r', 'R')] },
    });
    const mine = local({ toolPresets: { 'trend-line': [preset('a', 'A'), preset('b', 'B')] } });
    const server = local({
      toolPresets: {
        'trend-line': [preset('a', 'A')],
        ray: [preset('r', 'R')],
        arrow: [preset('x', 'X')],
      },
    });
    const next = rebase(mine, base, server);
    expect(Object.keys(next.toolPresets).sort()).toEqual(['arrow', 'trend-line']);
    expect(next.toolPresets['trend-line']?.map((p) => p.id)).toEqual(['a', 'b']);
  });

  it('nothing changed here takes the account as is', () => {
    const base = local({ theme: 'light' });
    const server = local({ theme: 'dark', savedColors: ['#123456'] });
    expect(same(rebase(base, base, server), server)).toBe(true);
  });
});
