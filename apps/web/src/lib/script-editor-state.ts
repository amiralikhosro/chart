import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { NEW_SCRIPT } from './script-library';

interface ScriptEditorState {
  open: boolean;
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
              }
            : { open: true },
        ),
      setOpen: (open) => set({ open }),
      setSource: (source) => set({ source }),
      patch: (p) => set(p),
    }),
    {
      name: 'script-editor:v1',
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: ({ open, source, name, savedId, visibility, attachedUid }) => ({
        open,
        source,
        name,
        savedId,
        visibility,
        attachedUid,
      }),
    },
  ),
);
