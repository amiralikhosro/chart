'use client';

import { useRef, useState } from 'react';
import { useModal } from '@/lib/use-modal';
import type { Interval } from '@repo/types';
import {
  INDICATOR_BY_ID,
  instanceLabel,
  resolveParams,
  supports,
  type ParamSpec,
} from '@/lib/indicators';
import { useAccess } from '@/lib/access';
import { useScriptEditor } from '@/lib/script-editor-state';
import { useScriptResults } from '@/lib/script-results';
import { inputValues, scriptLabel, type ScriptMeta } from '@/lib/scripts';
import { useWorkspace, type StudyInstance } from '@/lib/store';
import { ToolIcon } from './tool-icons';
import { UiIcon } from './ui-icons';

/** Active indicator instances under the legend: open settings, edit scripts, remove. */
export function StudyChips({
  studies,
  interval,
}: {
  studies: StudyInstance[];
  interval: Interval;
}) {
  // Chips act on the active chart: pressing inside a chart activates it first.
  const removeStudy = useWorkspace((s) => s.removeStudy);
  const setStudyHidden = useWorkspace((s) => s.setStudyHidden);
  const results = useScriptResults((s) => s.byUid);
  const { can } = useAccess();
  const [editing, setEditing] = useState<string | null>(null);
  if (studies.length === 0) return null;
  return (
    <ul
      className="pointer-events-auto flex basis-full flex-wrap gap-1 font-sans"
      aria-label="Active indicators"
    >
      {studies.map((inst) => {
        const isScript = inst.type === 'script';
        const def = isScript ? undefined : INDICATOR_BY_ID.get(inst.type);
        if (!isScript && !def) return null;
        const res = isScript ? results[inst.uid] : undefined;
        const meta = res?.meta ?? null;
        const full = isScript
          ? meta
            ? scriptLabel(meta, inst.params)
            : 'Script'
          : instanceLabel(def!, resolveParams(def!, inst.params));
        const short = isScript
          ? meta
            ? scriptLabel(meta, inst.params, true)
            : 'Script'
          : instanceLabel(def!, resolveParams(def!, inst.params), true);
        const error = res?.error;
        const hasSettings = isScript ? (meta?.inputs.length ?? 0) > 0 : def!.params.length > 0;
        const dim = def && !supports(def, interval);
        return (
          <li
            key={inst.uid}
            title={error ? `Line ${error.line}: ${error.message}` : undefined}
            className={`relative flex items-center rounded border bg-surface/80 px-0.5 text-xs ${
              error
                ? 'border-down text-down'
                : dim
                  ? 'border-border text-fg-muted/50 line-through'
                  : 'border-border text-fg-muted'
            } ${inst.hidden ? 'opacity-60' : ''}`}
          >
            <button
              type="button"
              aria-label={`${inst.hidden ? 'Show' : 'Hide'} ${full}`}
              aria-pressed={!!inst.hidden}
              title={inst.hidden ? 'Show on chart' : 'Hide from chart'}
              onClick={() => setStudyHidden(inst.uid, !inst.hidden)}
              className="grid size-6 place-items-center rounded hover:text-fg focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:size-8 [&_svg]:size-3.5"
            >
              <ToolIcon tool={inst.hidden ? 'eye-off' : 'eye'} />
            </button>
            <button
              type="button"
              disabled={!hasSettings}
              aria-label={`Settings for ${full}`}
              onClick={() => setEditing(editing === inst.uid ? null : inst.uid)}
              className="h-6 rounded px-1 hover:text-fg pointer-coarse:h-8 disabled:cursor-default disabled:hover:text-inherit"
            >
              {error ? `${short} — error` : short}
            </button>
            {isScript && can('scripts') && (
              <button
                type="button"
                aria-label={`Edit ${full}`}
                title="Edit source"
                onClick={() =>
                  useScriptEditor.getState().openEditor({
                    source: inst.source ?? '',
                    name: meta?.name ?? 'Script',
                    attachedUid: inst.uid,
                  })
                }
                className="grid h-6 place-items-center rounded px-1 text-fg-muted pointer-coarse:h-8 hover:text-fg"
              >
                {'</>'}
              </button>
            )}
            <button
              type="button"
              aria-label={`Remove ${full}`}
              onClick={() => removeStudy(inst.uid)}
              className="grid size-6 place-items-center rounded text-fg-muted hover:text-down pointer-coarse:size-8"
            >
              <UiIcon name="close" size={12} />
            </button>
            {editing === inst.uid &&
              (isScript ? (
                meta && (
                  <ParamsForm
                    title={meta.name}
                    specs={scriptSpecs(meta)}
                    values={Object.fromEntries(
                      Array.from(inputValues(meta, inst.params), (v, i) => [String(i), v]),
                    )}
                    uid={inst.uid}
                    onClose={() => setEditing(null)}
                  />
                )
              ) : (
                <ParamsForm
                  title={def!.name}
                  specs={def!.params}
                  values={resolveParams(def!, inst.params)}
                  uid={inst.uid}
                  onClose={() => setEditing(null)}
                />
              ))}
          </li>
        );
      })}
    </ul>
  );
}

/** Script inputs as parameter specs keyed by index. */
function scriptSpecs(meta: ScriptMeta): ParamSpec[] {
  return meta.inputs.map((inp, i) => ({
    key: String(i),
    label: inp.title,
    default: inp.default,
    min: inp.min ?? (inp.kind === 'bool' ? 0 : -1e9),
    max: inp.max ?? (inp.kind === 'bool' ? 1 : 1e9),
    step: inp.step ?? (inp.kind === 'float' ? 0.1 : 1),
  }));
}

function ParamsForm({
  title,
  specs,
  values,
  uid,
  onClose,
}: {
  title: string;
  specs: ParamSpec[];
  values: Record<string, number>;
  uid: string;
  onClose: () => void;
}) {
  const updateStudyParams = useWorkspace((s) => s.updateStudyParams);
  const [draft, setDraft] = useState(values);
  const formRef = useRef<HTMLFormElement>(null);
  useModal(formRef, onClose);
  const clamp = (p: ParamSpec, v: number) =>
    Math.min(p.max, Math.max(p.min, Number.isFinite(v) ? v : p.default));
  return (
    <form
      ref={formRef}
      role="dialog"
      aria-label={`${title} settings`}
      className="fixed left-1/2 top-24 z-50 w-72 max-w-[92vw] -translate-x-1/2 rounded-lg border border-border bg-surface p-3 text-sm text-fg shadow-menu"
      onSubmit={(e) => {
        e.preventDefault();
        updateStudyParams(
          uid,
          Object.fromEntries(specs.map((p) => [p.key, clamp(p, draft[p.key] ?? p.default)])),
        );
        onClose();
      }}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <p className="mb-2 font-medium">{title}</p>
      {specs.map((p) => (
        <label key={p.key} className="mb-2 flex items-center justify-between gap-3">
          <span className="text-fg-muted">{p.label}</span>
          <input
            type="number"
            inputMode="decimal"
            min={p.min}
            max={p.max}
            step={p.step ?? 1}
            value={draft[p.key] ?? p.default}
            onChange={(e) => setDraft((d) => ({ ...d, [p.key]: e.target.valueAsNumber }))}
            className="h-8 w-20 rounded border border-border bg-bg px-2 text-right font-mono outline-none focus:border-accent"
          />
        </label>
      ))}
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded px-2 py-1 text-fg-muted hover:bg-surface-raised"
        >
          Cancel
        </button>
        <button
          type="submit"
          className="rounded bg-accent px-3 py-1 text-accent-fg hover:bg-accent/90"
        >
          Apply
        </button>
      </div>
    </form>
  );
}
