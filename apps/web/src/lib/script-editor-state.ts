import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { safeStorage } from './safe-storage';
import { NEW_SCRIPT } from './script-library';

/** Bottom panel tabs. */
export type PanelTab = 'editor' | 'tester' | 'trading';

interface ScriptEditorState {
  open: boolean;
  /** Bottom panel tab. */
  tab: PanelTab;
  setTab: (tab: PanelTab) => void;
  source: string;
  name: string;
  /** Account script this draft was opened from / saved as. */
  savedId: string | null;
  visibility: 'private' | 'public';
  /** Study instance (on a chart) this draft updates. */
  attachedUid: string | null;
  /** Bumped when the source is replaced from outside the editor (open, new). */
  revision: number;
  openEditor: (
    draft?: Partial<
      Pick<ScriptEditorState, 'source' | 'name' | 'savedId' | 'visibility' | 'attachedUid'>
    >,
  ) => void;
  setOpen: (open: boolean) => void;
  setSource: (source: string) => void;
  patch: (
    p: Partial<Pick<ScriptEditorState, 'name' | 'savedId' | 'visibility' | 'attachedUid'>>,
  ) => void;
}

/** The script editor's draft survives reloads (persisted), the panel's open state too. */
export const useScriptEditor = create<ScriptEditorState>()(
  persist(
    (set) => ({
      open: false,
      tab: 'editor',
      setTab: (tab) => set({ tab, open: true }),
      source: NEW_SCRIPT,
      name: 'My script',
      savedId: null,
      visibility: 'private',
      attachedUid: null,
      revision: 0,
      openEditor: (draft) =>
        set((s) =>
          draft
            ? {
                open: true,
                source: draft.source ?? s.source,
                name: draft.name ?? s.name,
                savedId: draft.savedId === undefined ? null : draft.savedId,
                visibility: draft.visibility ?? 'private',
                attachedUid: draft.attachedUid === undefined ? null : draft.attachedUid,
                revision: s.revision + 1,
                tab: 'editor',
              }
            : { open: true, tab: 'editor' },
        ),
      setOpen: (open) => set({ open }),
      setSource: (source) => set({ source }),
      patch: (p) => set(p),
    }),
    {
      name: 'script-editor:v1',
      storage: createJSONStorage(safeStorage),
      skipHydration: true,
      partialize: ({ open, tab, source, name, savedId, visibility, attachedUid }) => ({
        open,
        tab,
        source,
        name,
        savedId,
        visibility,
        attachedUid,
      }),
    },
  ),
);
