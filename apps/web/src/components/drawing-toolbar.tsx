'use client';

import { useEffect, useRef, useState } from 'react';
import { TOOL_GROUPS, TOOLS, type ToolGroup, type ToolId } from '@repo/chart-core';
import { useWorkspace } from '@/lib/store';
import { shortcutOf } from '@/lib/shortcuts';
import { ToolIcon } from './tool-icons';

/** "Trend line (Alt+T)". */
const withShortcut = (tool: ToolId, label: string) => {
  const k = shortcutOf(tool);
  return k ? `${label} (${k})` : label;
};

const btn =
  'grid size-9 place-items-center rounded-md text-fg-muted hover:bg-surface-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent';

/** Left vertical toolbar: cursor, one button per tool group (remembers the last tool), magnet. */
export function DrawingToolbar() {
  const { activeTool, setActiveTool, magnet, toggleMagnet, magnetMode, setMagnetMode } =
    useWorkspace();
  const [magnetMenu, setMagnetMenu] = useState(false);
  const [lastInGroup, setLastInGroup] = useState<Partial<Record<ToolGroup, ToolId>>>({});
  const [open, setOpen] = useState<ToolGroup | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(null);
    // Escape closes it too, wherever focus is.
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  useEffect(() => {
    if (!magnetMenu) return;
    const close = (e: MouseEvent) =>
      !root.current?.contains(e.target as Node) && setMagnetMenu(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMagnetMenu(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [magnetMenu]);

  const pick = (tool: ToolId, group: ToolGroup) => {
    setLastInGroup((m) => ({ ...m, [group]: tool }));
    setActiveTool(tool);
    setOpen(null);
  };

  return (
    <nav
      ref={root}
      aria-label="Drawing tools"
      className="flex flex-col items-center gap-0.5 border-r border-border bg-surface px-1 py-2"
    >
      <button
        type="button"
        className={`${btn} ${activeTool === null ? 'bg-surface-raised text-fg' : ''}`}
        aria-pressed={activeTool === null}
        aria-label="Cursor"
        title="Cursor (Esc)"
        onClick={() => setActiveTool(null)}
      >
        <ToolIcon tool="cursor" />
      </button>
      <span className="my-1 h-px w-6 bg-border" aria-hidden />
      {TOOL_GROUPS.map(({ group, label }) => {
        const tools = TOOLS.filter((t) => t.group === group);
        const active = tools.some((t) => t.id === activeTool);
        // Show the active tool (also when picked by a shortcut), else the last one used here.
        const current = active ? activeTool! : (lastInGroup[group] ?? tools[0]!.id);
        return (
          <div key={group} className="relative flex">
            <button
              type="button"
              className={`${btn} ${active ? 'bg-surface-raised text-accent' : ''}`}
              aria-pressed={active}
              aria-label={TOOLS.find((t) => t.id === current)!.label}
              title={withShortcut(current, TOOLS.find((t) => t.id === current)!.label)}
              onClick={() => (active ? setActiveTool(null) : pick(current, group))}
            >
              <ToolIcon tool={current} />
            </button>
            {tools.length > 1 && (
              <button
                type="button"
                aria-label={`More ${label.toLowerCase()} tools`}
                aria-expanded={open === group}
                onClick={() => setOpen(open === group ? null : group)}
                className="absolute -right-0.5 bottom-0.5 h-3 w-2 text-[8px] leading-none text-fg-muted hover:text-fg"
              >
                ▸
              </button>
            )}
            {open === group && (
              <ul
                role="menu"
                aria-label={label}
                className="absolute left-10 top-0 z-40 w-52 rounded-lg border border-border bg-surface py-1 shadow-2xl"
              >
                <li className="px-3 py-1 text-[11px] uppercase tracking-wide text-fg-muted">
                  {label}
                </li>
                {tools.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => pick(t.id, group)}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-surface-raised ${
                        t.id === activeTool ? 'text-accent' : ''
                      }`}
                    >
                      <ToolIcon tool={t.id} />
                      <span className="flex-1">{t.label}</span>
                      {shortcutOf(t.id) && (
                        <span className="text-xs text-fg-muted">{shortcutOf(t.id)}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
      <span className="my-1 h-px w-6 bg-border" aria-hidden />
      <div className="relative flex">
        <button
          type="button"
          className={`${btn} ${magnet ? 'bg-surface-raised text-accent' : ''}`}
          aria-pressed={magnet}
          aria-label={`Magnet (${magnetMode})`}
          title={`${magnetMode === 'strong' ? 'Strong' : 'Weak'} magnet: snap points to open/high/low/close. Hold Ctrl/⌘ to invert while drawing.`}
          onClick={toggleMagnet}
        >
          <ToolIcon tool="magnet" />
          {magnet && (
            <span aria-hidden className="absolute bottom-0.5 left-1 text-[8px] font-bold">
              {magnetMode === 'strong' ? 'S' : 'W'}
            </span>
          )}
        </button>
        <button
          type="button"
          aria-label="Magnet mode"
          aria-expanded={magnetMenu}
          onClick={() => setMagnetMenu((o) => !o)}
          className="absolute -right-0.5 bottom-0.5 h-3 w-2 text-[8px] leading-none text-fg-muted hover:text-fg"
        >
          ▸
        </button>
        {magnetMenu && (
          <ul
            role="menu"
            aria-label="Magnet mode"
            className="absolute left-10 top-0 z-40 w-64 rounded-lg border border-border bg-surface py-1 shadow-2xl"
            onKeyDown={(e) => e.key === 'Escape' && setMagnetMenu(false)}
          >
            {(
              [
                ['weak', 'Weak magnet', 'Snaps when the pointer is near a bar’s O/H/L/C'],
                ['strong', 'Strong magnet', 'Always snaps to the nearest O/H/L/C'],
              ] as const
            ).map(([mode, label, hint]) => (
              <li key={mode}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={magnet && magnetMode === mode}
                  onClick={() => {
                    setMagnetMode(mode);
                    setMagnetMenu(false);
                  }}
                  className={`flex w-full flex-col px-3 py-1.5 text-left text-sm hover:bg-surface-raised ${
                    magnet && magnetMode === mode ? 'text-accent' : ''
                  }`}
                >
                  {label}
                  <span className="text-xs text-fg-muted">{hint}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <HideAllButton />
    </nav>
  );
}

/** Hides (or shows again) every drawing on the active chart's symbol. */
function HideAllButton() {
  const chart = useWorkspace((s) => s.chart);
  const list = useWorkspace((s) => s.drawings[s.ticker]);
  const hidden = !!list?.length && list.every((d) => d.hidden);
  return (
    <button
      type="button"
      className={`${btn} ${hidden ? 'bg-surface-raised text-accent' : ''}`}
      aria-pressed={hidden}
      aria-label={hidden ? 'Show all drawings' : 'Hide all drawings'}
      title={hidden ? 'Show all drawings' : 'Hide all drawings'}
      disabled={!list?.length}
      onClick={() => {
        for (const d of list ?? []) chart?.updateDrawing(d.id, { hidden: !hidden });
      }}
    >
      <ToolIcon tool={hidden ? 'eye-off' : 'eye'} />
    </button>
  );
}
