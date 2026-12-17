import type { Layout } from '@repo/types';
import { LayoutHttpError, layoutsApi } from './layouts-api';
import { stable } from './stable-json';
import { DEFAULT_LAYOUT_STATE, layoutStateOf, useWorkspace } from './store';
import { useToasts } from './toasts';

const AUTOSAVE_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

const today = () => new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/**
 * Owns every write to the signed-in user's account layouts.
 *
 * Invariants:
 * - One mutation at a time (saves, renames, opens are chained on `queue`).
 * - Every async result is tagged with the `generation` it started in; opening another
 *   layout, signing in/out or deleting bumps it, so a late response can never write
 *   into the store or onto a different layout.
 * - `synced` is the serialized state the server holds for the open layout; a save is
 *   sent only when the local state differs (no echo saves after open/adopt).
 * - `unsavedEdits` (stored on the device) is true from the first change the server doesn't
 *   hold until a save covers it, so a reload never drops them for the older server copy.
 */
class LayoutSync {
  private generation = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private synced: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private backoff = AUTOSAVE_MS;
  /** undefined until the session first resolves (signed out counts as a change then). */
  private userId: string | null | undefined = undefined;
  /** Signed out and settled: workspace edits now are guest edits. */
  private guest = false;
  /** Signed in, but the account's layouts can't be reached yet (retrying). */
  private offline = false;
  /** The user was told the server refuses this layout (until a save succeeds again). */
  private refused = false;
  /** A symbol opened by link (`/?symbol=`) that must survive the account layout loading. */
  private linked: string | null = null;

  /** Opens `ticker` on the active chart now, and again once the account layout is adopted. */
  linkSymbol(ticker: string): void {
    this.linked = ticker;
    useWorkspace.getState().setTicker(ticker);
  }
  private unsubscribe: (() => void) | null = null;

  /** Called when the resolved session user changes (null = signed out). */
  async setUser(userId: string | null): Promise<void> {
    if (userId === this.userId) return;
    const previous = this.userId;
    this.userId = userId;
    const gen = this.reset();
    const store = useWorkspace.getState();
    this.guest = false;
    if (!userId) {
      this.linked = null;
      // Signing out leaves a clean local workspace, so the next account on this device
      // never imports the previous account's layout (it is saved on the server).
      // A session that ended while the page was closed: edits it couldn't save become guest
      // edits, kept as a layout of their own on the next sign-in.
      if (!previous && store.layout && store.unsavedEdits)
        useWorkspace.setState({ guestEdits: true });
      useWorkspace.setState({ unsavedEdits: false });
      if (previous) useWorkspace.setState({ guestEdits: false });
      store.setLayout(null);
      store.setSaveStatus('idle');
      if (previous) store.applyLayout(DEFAULT_LAYOUT_STATE);
      this.guest = true;
      return;
    }
    await this.load(gen);
  }

  /** Opens the account's layout; retried until the API answers, or autosave would stay off. */
  private load(gen: number): Promise<void> {
    return this.run(gen, async () => {
      try {
        await this.loadOnce(gen);
        this.offline = false;
      } catch (e) {
        if (gen === this.generation) {
          this.offline = true;
          this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff * 2);
          this.timer = setTimeout(() => void this.load(gen), this.backoff);
        }
        throw e;
      }
    });
  }

  private async loadOnce(gen: number): Promise<void> {
    let layouts;
    try {
      // Imports the local workspace as the first layout — once, server-side.
      const local = layoutStateOf(useWorkspace.getState());
      const res = await layoutsApi.bootstrap('My layout', local);
      layouts = res.layouts;
      if (!res.created && useWorkspace.getState().guestEdits) {
        // The account already has layouts: keep what was built before signing in as a
        // layout of its own and open it, rather than dropping it.
        const name = `Before sign-in ${today()}`;
        let kept;
        try {
          kept = await layoutsApi.create(name, local);
        } catch {
          // Layout limit (or a bad state): leave the chart on screen, unsaved, rather than
          // replacing it with an account layout.
          useToasts.getState().push({
            tone: 'error',
            title: "Your chart isn't saved to your account yet",
            body: 'Delete a layout you no longer need, then use "Save as" to keep this one.',
          });
          this.linked = null;
          return;
        }
        useWorkspace.setState({ guestEdits: false });
        this.adopt(gen, kept, false);
        useToasts.getState().push({
          tone: 'info',
          title: 'Your chart was saved to your account',
          body: `The workspace you set up before signing in is now the layout "${kept.name}".`,
        });
        this.linked = null;
        return;
      }
      useWorkspace.setState({ guestEdits: false });
    } catch {
      // The local workspace may not validate (too large, stale schema): don't strand the
      // user — open what exists, or start from defaults.
      layouts = await layoutsApi.list();
      if (layouts.length === 0)
        layouts = [await layoutsApi.create('My layout', DEFAULT_LAYOUT_STATE)];
    }
    const remembered = layouts.find((l) => l.id === useWorkspace.getState().layout?.id);
    const pick = remembered ?? layouts[0]!;
    const server = await layoutsApi.get(pick.id);
    const { unsavedEdits, layout: pointer } = useWorkspace.getState();
    if (!remembered || !unsavedEdits || !pointer) this.adopt(gen, server);
    else await this.recover(gen, server, pointer.version);
    if (this.linked && gen === this.generation) {
      // A user change on top of the layout: autosave keeps it.
      useWorkspace.getState().setTicker(this.linked);
    }
    this.linked = null;
  }

  /** This device holds edits its last saves couldn't deliver: keep them, not the server's copy. */
  private async recover(gen: number, server: Layout, base: number): Promise<void> {
    if (gen !== this.generation) return;
    const local = layoutStateOf(useWorkspace.getState());
    if (server.version === base) {
      // Nobody saved since: carry on where this device stopped.
      this.setPointer(server);
      this.synced = stable(server.state);
      this.schedule(0);
      return;
    }
    if (stable(server.state) === stable(local)) return this.adopt(gen, server);
    let kept;
    try {
      kept = await layoutsApi.create(`Unsaved changes ${today()}`, local);
    } catch (e) {
      // At the layout limit: the chart stays on screen unsaved. Trouble reaching the server
      // is retried by `load`, with the edits still marked.
      if (!(e instanceof LayoutHttpError) || e.status >= 500) throw e;
      useWorkspace.setState({ unsavedEdits: false, guestEdits: true });
      useWorkspace.getState().setLayout(null);
      useToasts.getState().push({
        tone: 'error',
        title: "Your latest changes aren't saved to your account",
        body: 'Delete a layout you no longer need, then use "Save as" to keep this chart.',
      });
      return;
    }
    this.adopt(gen, kept, false);
    useToasts.getState().push({
      tone: 'info',
      title: 'Your unsaved changes were kept',
      body: `"${server.name}" was changed elsewhere meanwhile, so yours are now the layout "${kept.name}".`,
    });
  }

  open(id: string): Promise<void> {
    const gen = this.reset();
    return this.run(gen, async () => this.adopt(gen, await layoutsApi.get(id)));
  }

  saveAs(name: string): Promise<void> {
    const gen = this.reset();
    return this.run(gen, async () => {
      const created = await layoutsApi.create(name, layoutStateOf(useWorkspace.getState()));
      this.adopt(gen, created, false);
    });
  }

  rename(name: string): Promise<void> {
    const gen = this.generation;
    return this.run(gen, async () => {
      const layout = useWorkspace.getState().layout;
      if (!layout) return;
      const res = await layoutsApi.rename(layout.id, name, layout.version);
      if (gen !== this.generation) return;
      if ('ok' in res) this.setPointer(res.ok);
      else if (this.onlyVersionMoved(res.conflict)) {
        // Only the version moved (our own autosave): retry on top of it.
        const again = await layoutsApi.rename(layout.id, name, res.conflict.version);
        if (gen === this.generation) this.setPointer('ok' in again ? again.ok : again.conflict);
      } else this.adoptConflict(gen, res.conflict);
    });
  }

  /** Deletes the open layout, then opens another (or a fresh default one). */
  remove(): Promise<void> {
    const gen = this.reset();
    return this.run(gen, async () => {
      const layout = useWorkspace.getState().layout;
      if (!layout) return;
      await layoutsApi.remove(layout.id);
      const rest = (await layoutsApi.list()).filter((l) => l.id !== layout.id);
      // Never resurrect the deleted layout's contents.
      const next = rest[0]
        ? await layoutsApi.get(rest[0].id)
        : await layoutsApi.create('My layout', DEFAULT_LAYOUT_STATE);
      this.adopt(gen, next);
    });
  }

  /** Current serialized server state (tests/diagnostics). */
  get syncedState(): string | null {
    return this.synced;
  }

  /** Saves pending changes now (before signing out: afterwards they can't be). */
  flush(): Promise<unknown> {
    if (this.timer && this.synced !== null) {
      clearTimeout(this.timer);
      this.timer = null;
      const gen = this.generation;
      return this.run(gen, () => this.save(gen));
    }
    return this.queue;
  }

  /** Start listening to workspace changes (idempotent). */
  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = useWorkspace.subscribe((s, prev) => {
      const changed =
        s.charts !== prev.charts ||
        s.activeChart !== prev.activeChart ||
        s.grid !== prev.grid ||
        s.sync !== prev.sync ||
        s.secondary !== prev.secondary ||
        s.watchlist !== prev.watchlist ||
        s.watchlists !== prev.watchlists ||
        s.activeWatchlist !== prev.activeWatchlist ||
        s.drawings !== prev.drawings ||
        s.drawingStyle !== prev.drawingStyle ||
        s.magnet !== prev.magnet ||
        s.magnetMode !== prev.magnetMode;
      // Edits the account doesn't have yet are kept as a layout of their own on loading it.
      if (changed && s.layout && !s.unsavedEdits && (this.offline || this.synced !== null))
        useWorkspace.setState({ unsavedEdits: true });
      else if (changed && (this.guest || this.offline) && !s.layout && !s.guestEdits)
        useWorkspace.setState({ guestEdits: true });
      if (!s.layout || this.synced === null) return;
      if (changed) this.schedule(AUTOSAVE_MS);
    });
    // The tab may be closing: don't sit out the autosave delay.
    globalThis.document?.addEventListener('visibilitychange', () => {
      if (document.hidden && this.timer) void this.flush();
    });
  }

  // ------------------------------------------------------------------ internals

  private reset(): number {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.synced = null;
    this.offline = false;
    this.backoff = AUTOSAVE_MS;
    return ++this.generation;
  }

  /** Serializes `task` after any in-flight mutation; drops it if superseded meanwhile. */
  private run(gen: number, task: () => Promise<void>): Promise<void> {
    const next = this.queue.then(async () => {
      if (gen !== this.generation) return;
      try {
        await task();
      } catch {
        if (gen === this.generation) useWorkspace.getState().setSaveStatus('error');
      }
    });
    this.queue = next;
    return next;
  }

  private schedule(delay: number): void {
    if (this.timer) clearTimeout(this.timer);
    const gen = this.generation;
    this.timer = setTimeout(() => void this.run(gen, () => this.save(gen)), delay);
  }

  private async save(gen: number): Promise<void> {
    const s = useWorkspace.getState();
    const layout = s.layout;
    if (!layout || this.synced === null) return;
    const state = layoutStateOf(s);
    const json = stable(state);
    if (json === this.synced) {
      if (s.unsavedEdits) useWorkspace.setState({ unsavedEdits: false });
      return;
    }
    s.setSaveStatus('saving');
    let res;
    try {
      res = await layoutsApi.save(layout.id, state, layout.version);
    } catch (e) {
      if (gen !== this.generation) return;
      const status = e instanceof LayoutHttpError ? e.status : 0;
      useWorkspace.getState().setSaveStatus('error');
      if (status === 404) {
        void this.reopen(); // deleted in another tab/device: open whatever exists
      } else if (status === 0 || status >= 500) {
        // Network/server trouble: back off, then try again.
        this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff * 2);
        this.schedule(this.backoff);
      }
      // Other 4xx (invalid, too large, signed out): stop until the next change.
      if ((status === 400 || status === 413) && !this.refused) {
        this.refused = true;
        useToasts.getState().push({
          tone: 'error',
          title: "This layout can't be saved to your account",
          body:
            status === 413
              ? 'It holds too many drawings. Delete some (brush strokes take the most room).'
              : 'Undo the last change, or delete the drawing you just added.',
        });
      }
      return;
    }
    if (gen !== this.generation) return;
    this.backoff = AUTOSAVE_MS;
    this.refused = false;
    if ('ok' in res) {
      this.synced = json;
      this.setPointer(res.ok);
      useWorkspace.getState().setSaveStatus('saved');
    } else if (this.onlyVersionMoved(res.conflict)) {
      this.setPointer(res.conflict);
      this.schedule(0); // same server state, newer version (e.g. a rename): just resend
      return;
    } else {
      this.adoptConflict(gen, res.conflict);
      return;
    }
    // Changes made while the request was in flight.
    if (stable(layoutStateOf(useWorkspace.getState())) !== this.synced) this.schedule(AUTOSAVE_MS);
    else useWorkspace.setState({ unsavedEdits: false });
  }

  private onlyVersionMoved(server: Layout): boolean {
    return this.synced !== null && stable(server.state) === this.synced;
  }

  private adopt(gen: number, layout: Layout, apply = true): void {
    if (gen !== this.generation) return;
    const s = useWorkspace.getState();
    if (apply) s.applyLayout(layout.state);
    this.setPointer(layout);
    this.synced = stable(layoutStateOf(useWorkspace.getState()));
    useWorkspace.setState({ unsavedEdits: false });
    s.setSaveStatus('saved');
  }

  /** Another tab/device changed the layout: its version wins, and the user is told. */
  private adoptConflict(gen: number, layout: Layout): void {
    this.adopt(gen, layout);
    useWorkspace.getState().setSaveStatus('conflict');
  }

  private setPointer(l: Layout): void {
    useWorkspace.getState().setLayout({ id: l.id, name: l.name, version: l.version });
  }

  /** Opens the most recent layout, or a fresh default one when none is left. */
  private reopen(): Promise<void> {
    const gen = this.reset();
    return this.run(gen, async () => {
      const [first] = await layoutsApi.list();
      this.adopt(
        gen,
        first
          ? await layoutsApi.get(first.id)
          : await layoutsApi.create('My layout', DEFAULT_LAYOUT_STATE),
      );
    });
  }
}

export { stable };

export const layoutSync = new LayoutSync();
