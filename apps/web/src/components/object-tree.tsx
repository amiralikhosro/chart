'use client';

import { useState } from 'react';
import { TOOLS, type Drawing, type ToolId } from '@repo/chart-core';
import { useWorkspace } from '@/lib/store';
import { ToolIcon } from './tool-icons';

const LABEL = new Map<ToolId, string>(TOOLS.map((t) => [t.id, t.label]));

const iconBtn =
  'grid size-6 place-items-center rounded text-fg-muted hover:bg-surface-raised hover:text-fg';

/** Every drawing on the active chart's symbol: select, show/hide, lock, delete. */
export function ObjectTree() {
  const chart = useWorkspace((s) => s.chart);
  const ticker = useWorkspace((s) => s.ticker);
  const list = useWorkspace((s) => s.drawings[ticker]) ?? [];
  const selected = useWorkspace((s) => s.selectedDrawing);
  const [confirmClear, setConfirmClear] = useState(false);

  const patchAll = (patch: Partial<Pick<Drawing, 'hidden' | 'locked'>>) => {
    for (const d of list) chart?.updateDrawing(d.id, patch);
  };
  const allHidden = list.length > 0 && list.every((d) => d.hidden);
  const allLocked = list.length > 0 && list.every((d) => d.locked);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5 text-xs">
        <span className="font-medium text-fg-muted">
          {list.length} drawing{list.length === 1 ? '' : 's'}
        </span>
        <span className="ml-auto" />
        <button
          type="button"
          disabled={!list.length}
          onClick={() => patchAll({ hidden: !allHidden })}
          className="rounded px-1.5 py-0.5 text-fg-muted hover:bg-surface-raised hover:text-fg disabled:opacity-40"
        >
          {allHidden ? 'Show all' : 'Hide all'}
        </button>
        <button
          type="button"
          disabled={!list.length}
          onClick={() => patchAll({ locked: !allLocked })}
          className="rounded px-1.5 py-0.5 text-fg-muted hover:bg-surface-raised hover:text-fg disabled:opacity-40"
        >
          {allLocked ? 'Unlock all' : 'Lock all'}
        </button>
        <button
          type="button"
          disabled={!list.length}
          onClick={() => {
            if (!confirmClear) return setConfirmClear(true);
            for (const d of list) chart?.deleteDrawing(d.id);
            setConfirmClear(false);
          }}
          onBlur={() => setConfirmClear(false)}
          className={`rounded px-1.5 py-0.5 hover:bg-surface-raised disabled:opacity-40 ${
            confirmClear ? 'font-semibold text-down' : 'text-fg-muted hover:text-down'
          }`}
        >
          {confirmClear ? 'Confirm delete' : 'Delete all'}
        </button>
      </div>
      {list.length === 0 ? (
        <p className="px-3 py-6 text-center text-sm text-fg-muted">
          No drawings on {ticker.split(':')[1] ?? ticker}. Pick a tool on the left toolbar.
        </p>
      ) : (
        <ul aria-label="Drawings" className="min-h-0 flex-1 overflow-y-auto py-1">
          {[...list].reverse().map((d) => {
            const name = LABEL.get(d.tool) ?? d.tool;
            return (
              <li
                key={d.id}
                className={`group flex items-center gap-1.5 px-2 py-0.5 text-sm ${
                  d.id === selected ? 'bg-accent/15' : 'hover:bg-surface-raised/60'
                }`}
              >
                <span className="shrink-0 text-fg-muted" style={{ color: d.style.color }}>
                  <ToolIcon tool={d.tool} />
                </span>
                <button
                  type="button"
                  onClick={() => chart?.selectDrawing(d.id)}
                  disabled={d.hidden}
                  className={`min-w-0 flex-1 truncate text-left ${d.hidden ? 'text-fg-muted line-through' : ''}`}
                >
                  {name}
                  {d.text ? <span className="text-fg-muted"> · {d.text}</span> : null}
                </button>
                <button
                  type="button"
                  aria-label={`${d.hidden ? 'Show' : 'Hide'} ${name}`}
                  aria-pressed={!!d.hidden}
                  onClick={() => chart?.updateDrawing(d.id, { hidden: !d.hidden })}
                  className={iconBtn}
                >
                  <ToolIcon tool={d.hidden ? 'eye-off' : 'eye'} />
                </button>
                <button
                  type="button"
                  aria-label={`${d.locked ? 'Unlock' : 'Lock'} ${name}`}
                  aria-pressed={!!d.locked}
                  onClick={() => chart?.updateDrawing(d.id, { locked: !d.locked })}
                  className={`${iconBtn} ${d.locked ? 'text-accent' : ''}`}
                >
                  <ToolIcon tool="lock" />
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${name}`}
                  onClick={() => chart?.deleteDrawing(d.id)}
                  className={`${iconBtn} hover:text-down`}
                >
                  <ToolIcon tool="trash" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
