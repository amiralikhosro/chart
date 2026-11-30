'use client';

import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useModal } from '@/lib/use-modal';
import { authClient } from '@/lib/auth-client';
import { useScriptEditor } from '@/lib/script-editor-state';
import { NEW_SCRIPT, SCRIPT_LIBRARY } from '@/lib/script-library';
import { scriptsApi } from '@/lib/scripts-api';
import { useWorkspace } from '@/lib/store';

type Tab = 'builtin' | 'mine' | 'community';

/** Open a script into the editor (or straight onto the chart). */
export function ScriptLibrary({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('builtin');
  const [q, setQ] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  useModal(dialogRef, onClose);
  const { data: session } = authClient.useSession();
  const openEditor = useScriptEditor((s) => s.openEditor);
  const mine = useQuery({
    queryKey: ['scripts', 'mine', session?.user.id],
    queryFn: scriptsApi.mine,
    enabled: !!session && tab === 'mine',
  });
  const community = useQuery({
    queryKey: ['scripts', 'community', q],
    queryFn: () => scriptsApi.library(q),
    enabled: tab === 'community',
  });

  const builtin = SCRIPT_LIBRARY.filter((s) => s.name.toLowerCase().includes(q.toLowerCase()));
  const rows: {
    key: string;
    name: string;
    sub: string;
    source: string;
    savedId?: string;
    visibility?: 'private' | 'public';
  }[] =
    tab === 'builtin'
      ? builtin.map((s) => ({ key: s.id, name: s.name, sub: s.category, source: s.source }))
      : tab === 'mine'
        ? (mine.data ?? [])
            .filter((s) => s.name.toLowerCase().includes(q.toLowerCase()))
            .map((s) => ({
              key: s.id,
              name: s.name,
              sub: s.visibility,
              source: s.source,
              savedId: s.id,
              visibility: s.visibility,
            }))
        : (community.data ?? []).map((s) => ({
            key: s.id,
            name: s.name,
            sub: `by ${s.author ?? 'someone'}`,
            source: s.source,
          }));

  const open = (r: (typeof rows)[number]) => {
    openEditor({
      source: r.source,
      name: r.name,
      savedId: r.savedId ?? null,
      visibility: r.visibility ?? 'private',
    });
    onClose();
  };
  const addToChart = (r: (typeof rows)[number]) => {
    useWorkspace.getState().addStudy('script', {}, r.source);
    onClose();
  };

  const tabBtn = (id: Tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      onClick={() => setTab(id)}
      className={`px-3 py-2 text-sm ${tab === id ? 'border-b-2 border-accent text-fg' : 'text-fg-muted hover:text-fg'}`}
    >
      {label}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Scripts"
        className="flex h-[min(560px,85vh)] w-[min(640px,94vw)] flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-menu"
      >
        <div role="tablist" className="flex border-b border-border px-2">
          {tabBtn('builtin', 'Built-in')}
          {tabBtn('mine', 'My scripts')}
          {tabBtn('community', 'Community')}
          <button
            type="button"
            className="ml-auto px-3 text-sm text-accent hover:underline"
            onClick={() => {
              openEditor({ source: NEW_SCRIPT, name: 'My script' });
              onClose();
            }}
          >
            New script
          </button>
        </div>
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search scripts"
          aria-label="Search scripts"
          className="border-b border-border bg-transparent px-3 py-2 text-sm outline-none placeholder:text-fg-muted"
        />
        <ul className="min-h-0 flex-1 overflow-y-auto py-1" aria-label="Script list">
          {tab === 'mine' && !session && (
            <li className="p-4 text-sm text-fg-muted">Sign in to see your saved scripts.</li>
          )}
          {rows.map((r) => (
            <li
              key={r.key}
              className="group flex items-center gap-2 px-3 py-1.5 hover:bg-surface-raised"
            >
              <button
                type="button"
                onClick={() => open(r)}
                className="flex flex-1 items-baseline gap-2 text-left text-sm"
              >
                <span>{r.name}</span>
                <span className="text-xs text-fg-muted">{r.sub}</span>
              </button>
              <button
                type="button"
                onClick={() => addToChart(r)}
                className="rounded px-2 text-xs text-accent opacity-0 hover:underline group-hover:opacity-100 focus:opacity-100"
                aria-label={`Add ${r.name} to chart`}
              >
                Add to chart
              </button>
            </li>
          ))}
          {rows.length === 0 && (tab !== 'mine' || session) && (
            <li className="p-4 text-sm text-fg-muted">Nothing here yet.</li>
          )}
        </ul>
      </div>
    </div>
  );
}
