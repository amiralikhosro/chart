import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Interval, Layout, LayoutState } from '@repo/types';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  bootstrap: vi.fn(),
  rename: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('./layouts-api', async (orig) => ({ ...(await orig<object>()), layoutsApi: api }));

const { layoutSync, stable } = await import('./layout-sync');
const { DEFAULT_LAYOUT_STATE, useWorkspace } = await import('./store');
const { LayoutHttpError } = await import('./layouts-api');

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
type Over = Partial<LayoutState> & { ticker?: string; interval?: Interval };
/** A v2 layout whose (single) chart takes `ticker`/`interval` from `over`. */
const state = ({ ticker, interval, ...rest }: Over = {}): LayoutState => ({
  ...DEFAULT_LAYOUT_STATE,
  ...rest,
  charts: [
    {
      ...DEFAULT_LAYOUT_STATE.charts[0]!,
      ...(ticker ? { ticker } : {}),
      ...(interval ? { interval } : {}),
    },
  ],
});
const withInterval = (interval: Interval) =>
  expect.objectContaining({ charts: [expect.objectContaining({ interval })] });
const layout = (id: string, over: Over = {}, version = 1): Layout => ({
  id,
  name: id === A ? 'A' : 'B',
  version,
  updatedAt: new Date(0).toISOString(),
  state: state(over),
});
/** jsonb returns keys sorted: simulate it so key order never matters. */
const asJsonb = (l: Layout): Layout => JSON.parse(stable(l));

let user = 0;
async function signIn(open: Layout) {
  api.bootstrap.mockResolvedValue({ created: false, layouts: [{ ...open, state: undefined }] });
  api.get.mockResolvedValue(asJsonb(open));
  await layoutSync.setUser(`user-${++user}`);
}

describe('layoutSync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.values(api).forEach((f) => f.mockReset());
    useWorkspace.getState().applyLayout(DEFAULT_LAYOUT_STATE);
    useWorkspace.setState({ layout: null, saveStatus: 'idle', guestEdits: false });
    layoutSync.start();
  });
  afterEach(() => vi.useRealTimers());

  it('opens the account layout on sign-in without echo-saving it', async () => {
    await signIn(layout(A, { interval: '4h' }));
    expect(useWorkspace.getState()).toMatchObject({
      interval: '4h',
      layout: { id: A, version: 1 },
      saveStatus: 'saved',
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.save).not.toHaveBeenCalled();
  });

  it('autosaves changes, debounced, with the version it read', async () => {
    await signIn(layout(A));
    api.save.mockImplementation(async (id, s: LayoutState, v: number) => ({
      ok: { ...layout(id), state: s, version: v + 1 },
    }));
    useWorkspace.getState().setInterval('15m');
    useWorkspace.getState().setInterval('4h');
    await vi.advanceTimersByTimeAsync(1100);
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.save).toHaveBeenCalledWith(A, withInterval('4h'), 1);
    expect(useWorkspace.getState().layout?.version).toBe(2);
  });

  it('a save still in flight never lands on a layout opened meanwhile', async () => {
    await signIn(layout(A));
    let release!: (v: unknown) => void;
    api.save.mockReturnValueOnce(new Promise((r) => (release = r)));
    useWorkspace.getState().setInterval('4h');
    await vi.advanceTimersByTimeAsync(1100); // save of A in flight
    api.get.mockResolvedValue(asJsonb(layout(B, { interval: '1D' })));
    const opening = layoutSync.open(B);
    release({ ok: layout(A, { interval: '4h' }, 2) });
    await opening;
    expect(useWorkspace.getState()).toMatchObject({ interval: '1D', layout: { id: B } });
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.save).toHaveBeenCalledTimes(1); // no save of B's state into A
  });

  it('a 409 caused only by our own version bump (rename) retries instead of reverting', async () => {
    await signIn(layout(A));
    useWorkspace.getState().setInterval('4h');
    // Server state equals what we last synced (default 1h) — only the version moved.
    api.save
      .mockResolvedValueOnce({ conflict: asJsonb({ ...layout(A), name: 'Renamed', version: 3 }) })
      .mockImplementation(async (id, s: LayoutState, v: number) => ({
        ok: { ...layout(id), state: s, version: v + 1 },
      }));
    await vi.advanceTimersByTimeAsync(1100);
    await vi.advanceTimersByTimeAsync(10);
    expect(api.save).toHaveBeenLastCalledWith(A, withInterval('4h'), 3);
    expect(useWorkspace.getState().interval).toBe('4h');
  });

  it('a real conflict adopts the server copy and says so', async () => {
    await signIn(layout(A));
    useWorkspace.getState().setInterval('4h');
    api.save.mockResolvedValueOnce({ conflict: asJsonb(layout(A, { interval: '1W' }, 7)) });
    await vi.advanceTimersByTimeAsync(1100);
    expect(useWorkspace.getState()).toMatchObject({
      interval: '1W',
      saveStatus: 'conflict',
      layout: { version: 7 },
    });
  });

  it('does not hammer the API on a 4xx', async () => {
    await signIn(layout(A));
    api.save.mockRejectedValue(new LayoutHttpError(400, 'bad'));
    useWorkspace.getState().setInterval('4h');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(useWorkspace.getState().saveStatus).toBe('error');
  });

  it('backs off on network errors', async () => {
    await signIn(layout(A));
    api.save.mockRejectedValue(new TypeError('network'));
    useWorkspace.getState().setInterval('4h');
    await vi.advanceTimersByTimeAsync(1100 + 2000 + 4000 + 100);
    expect(api.save).toHaveBeenCalledTimes(3);
  });

  it('sign-out resets the local workspace so the next account cannot import it', async () => {
    await signIn(layout(A, { ticker: 'BINANCE:ETHUSDT', drawings: { 'BINANCE:ETHUSDT': [] } }));
    await layoutSync.setUser(null);
    expect(useWorkspace.getState()).toMatchObject({
      ticker: 'BINANCE:BTCUSDT',
      layout: null,
    });
  });

  it('deleting the only layout starts a fresh default one, not a copy of it', async () => {
    await signIn(layout(A, { interval: '1W' }));
    api.list.mockResolvedValue([]);
    api.create.mockImplementation(async (name: string, s: LayoutState) => ({
      ...layout(B),
      name,
      state: s,
    }));
    await layoutSync.remove();
    expect(api.create).toHaveBeenCalledWith('My layout', DEFAULT_LAYOUT_STATE);
    expect(useWorkspace.getState()).toMatchObject({
      interval: '1h',
      layout: { id: B },
    });
  });

  it('falls back to existing layouts when importing the local workspace fails', async () => {
    api.bootstrap.mockRejectedValue(new LayoutHttpError(413, 'too large'));
    api.list.mockResolvedValue([{ id: B, name: 'B', version: 1, updatedAt: '' }]);
    api.get.mockResolvedValue(layout(B, { interval: '2h' }));
    await layoutSync.setUser(`user-${++user}`);
    expect(useWorkspace.getState()).toMatchObject({ interval: '2h', layout: { id: B } });
  });

  it('keeps a chart built while signed out as a new account layout and opens it', async () => {
    await layoutSync.setUser(null);
    useWorkspace.getState().setInterval('15m');
    expect(useWorkspace.getState().guestEdits).toBe(true);
    const kept = { ...layout(B, { interval: '15m' }), name: 'Before sign-in' };
    api.create.mockResolvedValue(asJsonb(kept));
    await signIn(layout(A, { interval: '4h' }));
    expect(api.create).toHaveBeenCalledWith(
      expect.stringMatching(/^Before sign-in/),
      withInterval('15m'),
    );
    expect(api.get).not.toHaveBeenCalled();
    expect(useWorkspace.getState()).toMatchObject({
      interval: '15m',
      layout: { id: B },
      guestEdits: false,
    });
  });

  it('without edits while signed out, sign-in opens the account layout (nothing imported)', async () => {
    await signIn(layout(A));
    await layoutSync.setUser(null); // sign-out resets the workspace: not a guest edit
    expect(useWorkspace.getState().guestEdits).toBe(false);
    await signIn(layout(A, { interval: '4h' }));
    expect(api.create).not.toHaveBeenCalled();
    expect(useWorkspace.getState().interval).toBe('4h');
  });

  it('at the layout limit the signed-out chart stays on screen instead of being replaced', async () => {
    await layoutSync.setUser(null);
    useWorkspace.getState().setInterval('15m');
    api.create.mockRejectedValue(new LayoutHttpError(409, 'limit'));
    await signIn(layout(A, { interval: '4h' }));
    expect(useWorkspace.getState()).toMatchObject({ interval: '15m', layout: null });
  });
});
