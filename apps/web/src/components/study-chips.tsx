'use client';

import { useState } from 'react';
import { INDICATOR_BY_ID, instanceLabel, resolveParams, supports } from '@/lib/indicators';
import type { Interval } from '@repo/types';
import { useWorkspace, type StudyInstance } from '@/lib/store';

/** Active indicator instances under the legend: open settings, remove. */
export function StudyChips({
  studies,
  interval,
}: {
  studies: StudyInstance[];
  interval: Interval;
}) {
  // Chips act on the active chart: pressing inside a chart activates it first.
  const removeStudy = useWorkspace((s) => s.removeStudy);
  const [editing, setEditing] = useState<string | null>(null);
  if (studies.length === 0) return null;
  return (
    <ul
      className="pointer-events-auto flex basis-full flex-wrap gap-1 font-sans"
      aria-label="Active indicators"
    >
      {studies.map((inst) => {
        const def = INDICATOR_BY_ID.get(inst.type);
        if (!def) return null;
        const params = resolveParams(def, inst.params);
        const full = instanceLabel(def, params);
        return (
          <li
            key={inst.uid}
            className={`relative flex items-center gap-1 rounded border border-border bg-surface/80 px-1.5 py-0.5 ${
              supports(def, interval) ? 'text-fg-muted' : 'text-fg-muted/50 line-through'
            }`}
          >
            <button
              type="button"
              disabled={def.params.length === 0}
              aria-label={`Settings for ${full}`}
              onClick={() => setEditing(editing === inst.uid ? null : inst.uid)}
              className="hover:text-fg disabled:cursor-default disabled:hover:text-fg-muted"
            >
              {instanceLabel(def, params, true)}
            </button>
            <button
              type="button"
              aria-label={`Remove ${full}`}
              onClick={() => removeStudy(inst.uid)}
              className="text-fg-muted hover:text-down"
            >
              ×
            </button>
            {editing === inst.uid && <StudySettings inst={inst} onClose={() => setEditing(null)} />}
          </li>
        );
      })}
    </ul>
  );
}

function StudySettings({ inst, onClose }: { inst: StudyInstance; onClose: () => void }) {
  const def = INDICATOR_BY_ID.get(inst.type)!;
  const updateStudyParams = useWorkspace((s) => s.updateStudyParams);
  const [draft, setDraft] = useState(() => resolveParams(def, inst.params));
  return (
    <form
      role="dialog"
      aria-label={`${def.name} settings`}
      className="absolute left-0 top-7 z-30 w-60 rounded-lg border border-border bg-surface p-3 text-sm text-fg shadow-2xl"
      onSubmit={(e) => {
        e.preventDefault();
        updateStudyParams(inst.uid, resolveParams(def, draft));
        onClose();
      }}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <p className="mb-2 font-medium">{def.name}</p>
      {def.params.map((p) => (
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
            className="h-7 w-20 rounded border border-border bg-bg px-2 text-right font-mono outline-none focus:border-accent"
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
