'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { authClient } from '@/lib/auth-client';
import { layoutSync } from '@/lib/layout-sync';
import { layoutsApi } from '@/lib/layouts-api';
import { useWorkspace } from '@/lib/store';
import { UiIcon } from './ui-icons';

const STATUS: Record<string, string> = {
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Not saved',
  idle: '',
};

/** Current layout name + save state; open, save as, rename, delete account layouts. */
export function LayoutMenu() {
  const { data: session } = authClient.useSession();
  const layout = useWorkspace((s) => s.layout);
  const saveStatus = useWorkspace((s) => s.saveStatus);
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const layouts = useQuery({
    queryKey: ['layouts', session?.user.id],
    queryFn: layoutsApi.list,
    enabled: !!session && open,
  });

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) {
        setOpen(false);
        setNaming(null);
        setConfirmDelete(false);
      }
    };
    // Escape closes it too, wherever focus is.
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  if (!session) {
    return (
      <span className="hidden whitespace-nowrap px-2 text-xs text-fg-muted xl:inline">
        Local workspace
      </span>
    );
  }

  const refresh = () => qc.invalidateQueries({ queryKey: ['layouts'] });
  // All writes go through the layout controller, which serializes them with autosave.
  const openLayout = async (id: string) => {
    setOpen(false);
    await layoutSync.open(id);
  };
  const submitName = async (name: string) => {
    if (naming === 'new') await layoutSync.saveAs(name);
    else await layoutSync.rename(name);
    setNaming(null);
    void refresh();
  };
  const remove = async () => {
    setConfirmDelete(false);
    setOpen(false);
    await layoutSync.remove();
    void refresh();
  };

  return (
    <div ref={root} className="relative flex items-center gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`Layout: ${layout?.name ?? '…'}`}
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 items-center gap-1 rounded-md px-2 text-sm hover:bg-surface-raised"
      >
        <span className="max-w-40 truncate">{layout?.name ?? '…'}</span>
        <UiIcon name="chevron-down" size={12} className="text-fg-muted" />
      </button>
      <span
        className={`text-xs ${saveStatus === 'error' ? 'text-down' : saveStatus === 'conflict' ? 'text-accent' : 'text-fg-muted'}`}
        data-testid="save-status"
      >
        {STATUS[saveStatus]}
      </span>
      {open && (
        <div className="absolute right-0 top-10 z-40 w-64 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto max-md:max-h-[75dvh] max-md:overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-menu">
          {naming ? (
            <form
              className="p-2"
              onSubmit={(e) => {
                e.preventDefault();
                const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
                if (name) void submitName(name);
              }}
            >
              <input
                name="name"
                autoFocus
                aria-label="Layout name"
                defaultValue={naming === 'rename' ? layout?.name : ''}
                placeholder="Layout name"
                maxLength={80}
                className="h-8 w-full rounded border border-border bg-bg px-2 text-sm outline-none focus:border-accent"
              />
            </form>
          ) : (
            <>
              <ul aria-label="Your layouts" className="max-h-64 overflow-y-auto">
                {layouts.data?.map((l) => (
                  <li key={l.id}>
                    <button
                      type="button"
                      onClick={() => void openLayout(l.id)}
                      aria-current={l.id === layout?.id}
                      className={`flex w-full items-center justify-between rounded px-3 py-2 text-left text-sm hover:bg-surface-raised ${
                        l.id === layout?.id ? 'text-accent' : ''
                      }`}
                    >
                      <span className="truncate">{l.name}</span>
                      <span className="text-2xs text-fg-muted">
                        {new Date(l.updatedAt).toLocaleDateString()}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="my-1 h-px bg-border" />
              <MenuItem onClick={() => setNaming('new')}>Save as new layout…</MenuItem>
              <MenuItem onClick={() => setNaming('rename')}>Rename…</MenuItem>
              <MenuItem
                danger
                onClick={() => (confirmDelete ? void remove() : setConfirmDelete(true))}
              >
                {confirmDelete ? 'Click again to delete this layout' : 'Delete layout'}
              </MenuItem>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function MenuItem({
  children,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full rounded px-3 py-2 text-left text-sm hover:bg-surface-raised ${danger ? 'text-down' : ''}`}
    >
      {children}
    </button>
  );
}
