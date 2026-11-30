'use client';

import { useRef } from 'react';
import { TOOLS } from '@repo/chart-core';
import { SHORTCUTS, shortcutOf } from '@/lib/shortcuts';
import { useModal } from '@/lib/use-modal';

const mod =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

const GENERAL: [string, string][] = [
  ['Search symbol', `${mod}K, or just start typing`],
  ['Undo / redo drawing changes', `${mod}Z / ${mod}Y`],
  ['Delete the selected drawings', 'Del'],
  ['Add / remove a drawing from the selection', 'Shift+click'],
  ['Select drawings in an area', 'Shift+drag on the chart'],
  ['Select all drawings', `${mod}A`],
  ['Copy / paste / duplicate a drawing', `${mod}C / ${mod}V / ${mod}D`],
  ['Cancel drawing / deselect', 'Esc'],
  ['Finish a path', 'Double-click or Enter'],
  ['Draw a line horizontally', 'Hold Shift while placing or dragging a point'],
  ['Drawing settings', 'Double-click the drawing'],
  ['Drawing or chart actions', 'Right-click'],
  ['Invert the magnet while drawing', `Hold ${mod.replace('+', '')}`],
  ['Reset chart view', shortcutOf('trend-line')?.startsWith('⌥') ? '⌥R' : 'Alt+R'],
  ['This list', '?'],
];

/** Every keyboard shortcut and mouse gesture of the workspace. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref, onClose);
  const tools = Object.values(SHORTCUTS).map((id) => [
    TOOLS.find((t) => t.id === id)?.label ?? id,
    shortcutOf(id) ?? '',
  ]);
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="max-h-[85dvh] w-[min(560px,94vw)] overflow-y-auto rounded-lg border border-border bg-surface p-5 shadow-menu"
      >
        <h2 className="mb-3 text-lg font-semibold">Keyboard shortcuts</h2>
        <div className="grid gap-6 sm:grid-cols-2">
          {[
            ['General', GENERAL],
            ['Drawing tools', tools],
          ].map(([title, rows]) => (
            <section key={title as string}>
              <h3 className="mb-1 text-xs font-semibold text-fg-muted">{title as string}</h3>
              <dl className="grid gap-1 text-sm">
                {(rows as string[][]).map(([what, keys]) => (
                  <div key={what} className="flex justify-between gap-3">
                    <dt>{what}</dt>
                    <dd className="shrink-0 font-mono text-xs text-fg-muted">{keys}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mt-4 h-8 w-full rounded-md border border-border text-sm hover:bg-surface-raised"
        >
          Close
        </button>
      </div>
    </div>
  );
}
