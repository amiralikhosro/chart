'use client';

import { useQueryClient } from '@tanstack/react-query';
import { basicSetup } from 'codemirror';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { useEffect, useRef, useState } from 'react';
import { authClient } from '@/lib/auth-client';
import { chartscript, toRange } from '@/lib/editor/chartscript';
import { loadEngine, type Engine } from '@/lib/engine';
import { useScriptEditor } from '@/lib/script-editor-state';
import type { Diagnostic } from '@/lib/scripts';
import { scriptsApi } from '@/lib/scripts-api';
import { useWorkspace } from '@/lib/store';
import { useToasts } from '@/lib/toasts';
import { ScriptLibrary } from './script-library-dialog';
import { StrategyTester } from './strategy-tester';
import { TradingPanel } from './trading-panel';
import { UiIcon } from './ui-icons';

const PANEL_LABEL = {
  editor: 'Script editor',
  tester: 'Strategy tester',
  trading: 'Paper trading',
} as const;

/** Bottom panel: ChartScript editor with live diagnostics, library, save/publish, add to chart. */
export function ScriptEditor() {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const {
    source,
    name,
    savedId,
    visibility,
    attachedUid,
    revision,
    setSource,
    patch,
    setOpen,
    tab,
    setTab,
  } = useScriptEditor();
  const studies = useWorkspace((s) => s.studies);
  const attached = attachedUid !== null && studies.some((x) => x.uid === attachedUid);
  const { data: session } = authClient.useSession();
  const qc = useQueryClient();
  const errors = diagnostics.filter((d) => d.severity === 'error');

  useEffect(() => {
    void loadEngine().then(setEngine);
  }, []);

  // (Re)create the editor when the engine is ready or the source is replaced from outside.
  useEffect(() => {
    if (!engine || !host.current) return;
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: useScriptEditor.getState().source,
        extensions: [
          basicSetup,
          chartscript(engine, setDiagnostics),
          EditorView.updateListener.of((u) => u.docChanged && setSource(u.state.doc.toString())),
          EditorView.contentAttributes.of({ 'aria-label': 'Script source' }),
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
  }, [engine, revision, setSource]);

  const jump = (d: Diagnostic) => {
    const v = view.current;
    if (!v) return;
    const { from, to } = toRange(v.state.doc, d);
    v.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
    v.focus();
  };

  const applyToChart = () => {
    if (errors.length) return jump(errors[0]!);
    const ws = useWorkspace.getState();
    if (attached) ws.updateStudySource(attachedUid!, source);
    else patch({ attachedUid: ws.addStudy('script', {}, source) });
    if (/^\s*strategy\s+"/m.test(source)) setTab('tester');
  };

  const save = async () => {
    setSaving(true);
    try {
      const body = { name, source, visibility };
      const saved = savedId
        ? await scriptsApi.update(savedId, body)
        : await scriptsApi.create(body);
      patch({ savedId: saved.id });
      void qc.invalidateQueries({ queryKey: ['scripts'] });
      useToasts.getState().push({
        title: visibility === 'public' ? 'Published' : 'Saved',
        body: saved.name,
        tone: 'info',
      });
    } catch (e) {
      useToasts.getState().push({ title: 'Not saved', body: (e as Error).message, tone: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const btn = 'h-8 rounded-md px-2.5 text-sm hover:bg-surface-raised disabled:opacity-50';
  return (
    <section
      aria-label="Script editor"
      className="flex h-full min-h-0 flex-col border-t border-border bg-surface"
    >
      <div
        role="tablist"
        aria-label="Panel"
        className="flex items-center gap-1 border-b border-border px-2"
      >
        {(['editor', 'tester', 'trading'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`px-2 py-1.5 text-xs font-medium ${
              tab === t ? 'border-b-2 border-accent text-fg' : 'text-fg-muted hover:text-fg'
            }`}
          >
            {PANEL_LABEL[t]}
          </button>
        ))}
        <button
          type="button"
          className={`${btn} ml-auto`}
          aria-label="Close panel"
          onClick={() => setOpen(false)}
        >
          <UiIcon name="close" />
        </button>
      </div>
      {tab === 'tester' && <StrategyTester />}
      {tab === 'trading' && <TradingPanel />}
      <div
        className={`flex items-center gap-1.5 border-b border-border px-2 py-1 ${tab !== 'editor' ? 'hidden' : ''}`}
      >
        <input
          aria-label="Script name"
          value={name}
          maxLength={80}
          onChange={(e) => patch({ name: e.target.value })}
          className="h-8 w-48 rounded-md border border-transparent bg-transparent px-2 text-sm font-medium outline-none hover:border-border focus:border-accent"
        />
        <button type="button" className={btn} onClick={() => setLibraryOpen(true)}>
          Open…
        </button>
        {session && (
          <button
            type="button"
            className={btn}
            disabled={!engine || errors.length > 0}
            title="Alert on one of this script's alert(condition, message) lines, checked on the server at every bar close"
            onClick={() => {
              const ws = useWorkspace.getState();
              ws.setAlertDraft({ ticker: ws.ticker, script: { name, source, inputs: [] } });
            }}
          >
            Alert…
          </button>
        )}
        <span className="mx-1 h-5 w-px bg-border" aria-hidden />
        <button
          type="button"
          onClick={applyToChart}
          disabled={!engine}
          className="h-8 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:opacity-50"
        >
          {attached ? 'Update on chart' : 'Add to chart'}
        </button>
        {session ? (
          <>
            <select
              aria-label="Visibility"
              value={visibility}
              onChange={(e) => patch({ visibility: e.target.value as 'private' | 'public' })}
              className="h-8 rounded-md border border-border bg-bg px-1 text-sm"
            >
              <option value="private">Private</option>
              <option value="public">Public (library)</option>
            </select>
            <button type="button" className={btn} onClick={() => void save()} disabled={saving}>
              {saving ? 'Saving…' : savedId ? 'Save' : 'Save as…'}
            </button>
          </>
        ) : (
          <span className="px-2 text-xs text-fg-muted">Sign in to save and publish scripts</span>
        )}
        <span
          className={`ml-auto px-2 text-xs ${errors.length ? 'text-down' : 'text-fg-muted'}`}
          data-testid="script-status"
        >
          {!engine
            ? 'Loading…'
            : errors.length
              ? `${errors.length} error${errors.length > 1 ? 's' : ''}`
              : 'No errors'}
        </span>
      </div>
      <div
        className={`grid min-h-0 flex-1 grid-cols-[1fr_18rem] ${tab !== 'editor' ? 'hidden' : ''}`}
      >
        <div ref={host} className="min-h-0 overflow-hidden" />
        <ul
          aria-label="Problems"
          className="min-h-0 overflow-y-auto border-l border-border text-xs"
        >
          {diagnostics.length === 0 && <li className="p-3 text-fg-muted">No problems.</li>}
          {diagnostics.map((d, i) => (
            <li key={i}>
              <button
                type="button"
                onClick={() => jump(d)}
                className="flex w-full gap-2 px-3 py-1.5 text-left hover:bg-surface-raised"
              >
                <span className={d.severity === 'error' ? 'text-down' : 'text-accent'}>
                  {d.severity === 'error' ? (
                    <UiIcon name="close" size={14} />
                  ) : (
                    <UiIcon name="warning" size={14} />
                  )}
                </span>
                <span className="flex-1">{d.message}</span>
                <span className="font-mono text-fg-muted">
                  {d.line}:{d.col}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {libraryOpen && <ScriptLibrary onClose={() => setLibraryOpen(false)} />}
    </section>
  );
}
