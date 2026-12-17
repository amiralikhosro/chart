import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Drawing } from '@repo/chart-core';
import type { Layout, LayoutState, UserSettings } from '@repo/types';

// What a reload, another tab or a full disk does to the workspace stored on this device.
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

const KEY = 'workspace:v1';
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const BTC = 'BINANCE:BTCUSDT';
const disk = new Map<string, string>();
let refuse = false;

const line = (id: string): Drawing => ({
  id,
  tool: 'horizontal-line',
  points: [{ time: 1, price: 1 }],
  style: { color: '#fff', width: 1, dash: 'solid' },
});
const layout = (id: string, state: LayoutState, version = 1): Layout => ({
  id,
  name: id,
  version,
  updatedAt: new Date(0).toISOString(),
  state,
});

/** A page load: every module anew, the device's storage as it was left. */
async function load() {
  vi.resetModules();
  const mods = {
    ...(await import('./store')),
    ...(await import('./layout-sync')),
    ...(await import('./layouts-api')),
    ...(await import('./settings-sync')),
    ...(await import('./tab-sync')),
    ...(await import('./drawing-actions')),
    ...(await import('./toasts')),
  };
  await mods.useWorkspace.persist.rehydrate();
  return mods;
}
const stored = () =>
  JSON.parse(disk.get(KEY)!) as { state: { drawings: Record<string, Drawing[]> } };

beforeEach(() => {
  vi.useFakeTimers();
  disk.clear();
  refuse = false;
  Object.values(api).forEach((f) => f.mockReset());
  const storage = {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (refuse) throw new DOMException('full', 'QuotaExceededError');
      disk.set(k, v);
    },
    removeItem: (k: string) => void disk.delete(k),
  };
  const target = { addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('document', { ...target, visibilityState: 'visible' });
  vi.stubGlobal('window', { ...target, location: { protocol: 'http:', hostname: 'localhost' } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('account edits the server never received', () => {
  async function editOffline() {
    const m = await load();
    let server = layout(A, m.DEFAULT_LAYOUT_STATE);
    api.bootstrap.mockImplementation(async () => ({ created: false, layouts: [server] }));
    api.get.mockImplementation(async () => server);
    api.save.mockRejectedValue(new TypeError('Failed to fetch'));
    m.layoutSync.start();
    await m.layoutSync.setUser('u');
    m.useWorkspace.getState().setDrawings(BTC, [line('x1'), line('x2')]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(m.useWorkspace.getState().saveStatus).toBe('error');
    return { setServer: (l: Layout) => (server = l), initial: server };
  }

  it('survive a reload and are saved', async () => {
    await editOffline();
    api.save.mockImplementation(async (id: string, s: LayoutState, v: number) => ({
      ok: layout(id, s, v + 1),
    }));
    const m = await load();
    m.layoutSync.start();
    await m.layoutSync.setUser('u');
    await vi.advanceTimersByTimeAsync(2000);
    expect(m.useWorkspace.getState().drawings[BTC]).toHaveLength(2);
    expect(api.save.mock.lastCall![1].drawings[BTC]).toHaveLength(2);
    expect(api.create).not.toHaveBeenCalled();
    expect(m.useWorkspace.getState().unsavedEdits).toBe(false);
  });

  it('become a layout of their own when the layout was changed elsewhere meanwhile', async () => {
    const { setServer, initial } = await editOffline();
    setServer(layout(A, { ...initial.state, drawings: { [BTC]: [line('theirs')] } }, 7));
    api.create.mockImplementation(async (name: string, s: LayoutState) => ({
      ...layout(B, s),
      name,
    }));
    const m = await load();
    m.layoutSync.start();
    await m.layoutSync.setUser('u');
    expect(api.create.mock.lastCall![0]).toMatch(/^Unsaved changes/);
    expect(m.useWorkspace.getState().layout?.id).toBe(B);
    expect(m.useWorkspace.getState().drawings[BTC]?.map((d) => d.id)).toEqual(['x1', 'x2']);
  });

  it('says so once when the server refuses the layout', async () => {
    const m = await load();
    const server = layout(A, m.DEFAULT_LAYOUT_STATE);
    api.bootstrap.mockResolvedValue({ created: false, layouts: [server] });
    api.get.mockResolvedValue(server);
    api.save.mockRejectedValue(new m.LayoutHttpError(413, 'too large'));
    m.layoutSync.start();
    await m.layoutSync.setUser('u');
    for (const id of ['a', 'b']) {
      m.useWorkspace.getState().setDrawings(BTC, [line(id)]);
      await vi.advanceTimersByTimeAsync(1500);
    }
    expect(m.useToasts.getState().toasts).toHaveLength(1);
  });
});

it("undo never brings one layout's drawings into another", async () => {
  const m = await load();
  const D = m.DEFAULT_LAYOUT_STATE;
  const mine = { ...D, drawings: { [BTC]: [line('b1'), line('b2')] } };
  const chart = { setDrawings: () => {}, selectDrawing: () => {} } as never;
  m.useWorkspace.setState({ chart });
  m.addHorizontalLine(5, 1);
  m.useWorkspace.getState().applyLayout(mine);
  m.useWorkspace.setState({ chart });
  expect(m.stepDrawingHistory('undo')).toBe(false);
  expect(m.useWorkspace.getState().drawings[BTC]).toHaveLength(2);
});

describe('two tabs of a guest', () => {
  it("keep each other's drawings but their own charts", async () => {
    const a = await load();
    const b = await load();
    a.useWorkspace.getState().setTicker('BINANCE:ETHUSDT');
    a.useWorkspace.getState().setDrawings(BTC, [line('1'), line('2'), line('3')]);
    b.adoptStored(disk.get(KEY)!); // the browser's storage event
    b.useWorkspace.getState().setInterval('5m'); // B writes everything it holds
    expect(stored().state.drawings[BTC]).toHaveLength(3);
    expect(b.useWorkspace.getState().ticker).toBe(BTC);
    // Nothing new: no write that would come back as another event.
    const before = disk.get(KEY);
    b.adoptStored(before!);
    expect(disk.get(KEY)).toBe(before);
  });

  it('leave an account layout alone', async () => {
    const guest = await load();
    guest.useWorkspace.getState().setDrawings(BTC, []);
    const json = disk.get(KEY)!;
    const m = await load();
    m.useWorkspace.getState().setDrawings(BTC, [line('mine')]);
    m.useWorkspace.getState().setLayout({ id: A, name: 'A', version: 1 });
    m.adoptStored(json);
    expect(m.useWorkspace.getState().drawings[BTC]).toHaveLength(1);
  });
});

it('a full disk keeps the page working and tells the user once', async () => {
  const m = await load();
  refuse = true;
  expect(() => {
    m.useWorkspace.getState().setDrawings(BTC, [line('1')]);
    m.useWorkspace.getState().toggleTheme();
  }).not.toThrow();
  expect(m.useWorkspace.getState().drawings[BTC]).toHaveLength(1);
  expect(m.useToasts.getState().toasts).toHaveLength(1);
});

it('reloading an old device keeps what another device saved to the account', async () => {
  let account: UserSettings | null = null;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
    if (init.method === 'PUT')
      account = (JSON.parse(init.body as string) as { settings: UserSettings }).settings;
    return { ok: true, json: async () => ({ settings: account, updatedAt: null }) };
  });
  let m = await load();
  m.settingsSync.start();
  await m.settingsSync.setUser('u');
  m.useWorkspace.setState({ theme: 'light', favoriteTools: ['trend-line', 'brush'] });
  await vi.advanceTimersByTimeAsync(3000);
  // Another device: back to dark, one favorite removed.
  account = { ...account!, theme: 'dark', favoriteTools: ['brush'] };
  m = await load();
  m.settingsSync.start();
  await m.settingsSync.setUser('u');
  await vi.advanceTimersByTimeAsync(3000);
  expect(account).toMatchObject({ theme: 'dark', favoriteTools: ['brush'] });
  expect(m.useWorkspace.getState().theme).toBe('dark');
});
