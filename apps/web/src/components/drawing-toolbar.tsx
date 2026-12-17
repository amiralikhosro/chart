'use client';

import { useEffect, useRef, useState } from 'react';
import { TOOL_GROUPS, TOOLS, type ToolGroup, type ToolId } from '@repo/chart-core';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspace } from '@/lib/store';
import { patchDrawings } from '@/lib/drawing-actions';
import { presetPatch, type ToolPreset } from '@/lib/drawing-presets';
import { shortcutOf } from '@/lib/shortcuts';
import { ToolIcon } from './tool-icons';

/** "Trend line (Alt+T)". */
const withShortcut = (tool: ToolId, label: string) => {
  const k = shortcutOf(tool);
  return k ? `${label} (${k})` : label;
};

const btn =
  'grid size-9 place-items-center rounded-md text-fg-muted transition-[color,background-color,transform] duration-[var(--duration-ui)] ease-[var(--ease-out)] hover:bg-surface-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-[0.97]';

/**
 * Group-menu marker: a small corner triangle (drawn, not a glyph). Quieter than a full
 * chevron beside every rail button, and it never covers the tool icon.
 */
function Chevron() {
  return (
    <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden className="block">
      <path d="M7 2.5V7H2.5z" fill="currentColor" />
    </svg>
  );
}

function Star({ filled }: { filled: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="block">
      <path
        d="M6 1.2 7.4 4.3l3.3.4-2.4 2.3.6 3.3L6 8.6 3.1 10.3l.6-3.3L1.3 4.7l3.3-.4z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const NO_PRESETS: ToolPreset[] = [];

/**
 * Saved presets of one tool, under its row in the group menu. Picking one stars it as the
 * tool's default (new drawings start from it) and arms the tool; "Apply" restyles the
 * selected drawings of that tool (one undo step).
 */
function ToolPresetRows(props: { tool: ToolId; label: string; onPick: () => void }) {
  const presets = useWorkspace((s) => s.toolPresets[props.tool]) ?? NO_PRESETS;
  const defaultId = useWorkspace((s) => s.toolDefaultPresets[props.tool]);
  const setDefault = useWorkspace((s) => s.setDefaultToolPreset);
  const selectedIds = useWorkspace((s) => s.selectedDrawings);
  const list = useWorkspace((s) => s.drawings[s.ticker]);
  const selected = selectedIds.filter((id) =>
    list?.some((d) => d.id === id && d.tool === props.tool),
  );
  if (presets.length === 0) return null;
  const choose = (id: string | null) => {
    setDefault(props.tool, id);
    props.onPick();
  };
  const row = (active: boolean) =>
    `flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-9 pr-2 text-left text-xs hover:bg-surface-raised ${
      active ? 'text-accent' : 'text-fg-muted hover:text-fg'
    }`;
  return (
    <ul role="group" aria-label={`${props.label} presets`} className="pb-1">
      <li className="flex">
        <button
          type="button"
          role="menuitemradio"
          aria-checked={!defaultId}
          onClick={() => choose(null)}
          className={row(!defaultId)}
        >
          <span className="size-2.5 shrink-0 rounded-full border border-border" aria-hidden />
          <span className="flex-1 truncate">Default style</span>
        </button>
      </li>
      {presets.map((p) => (
        <li key={p.id} className="flex items-center">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={defaultId === p.id}
            title={`Use “${p.name}” for new ${props.label.toLowerCase()} drawings`}
            onClick={() => choose(p.id)}
            className={row(defaultId === p.id)}
          >
            <span
              className="size-2.5 shrink-0 rounded-full border border-border"
              style={{ background: p.style.color }}
              aria-hidden
            />
            <span className="flex-1 truncate">{p.name}</span>
            {defaultId === p.id && <Star filled />}
          </button>
          {selected.length > 0 && (
            <button
              type="button"
              role="menuitem"
              aria-label={`Apply ${p.name} to the selected ${props.label.toLowerCase()}`}
              title="Apply to the selected drawing(s)"
              onClick={() => patchDrawings(selected, () => presetPatch(p))}
              className="mr-2 rounded-sm px-1.5 py-0.5 text-xs text-fg-muted hover:bg-surface-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
            >
              Apply
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Left vertical toolbar: cursor, one button per tool group (remembers the last tool), magnet. */
export function DrawingToolbar() {
  const { activeTool, setActiveTool, magnet, toggleMagnet, magnetMode, setMagnetMode } =
    useWorkspace(
      useShallow((s) => ({
        activeTool: s.activeTool,
        setActiveTool: s.setActiveTool,
        magnet: s.magnet,
        toggleMagnet: s.toggleMagnet,
        magnetMode: s.magnetMode,
        setMagnetMode: s.setMagnetMode,
      })),
    );
  const [magnetMenu, setMagnetMenu] = useState(false);
  const [lastInGroup, setLastInGroup] = useState<Partial<Record<ToolGroup, ToolId>>>({});
  const [open, setOpen] = useState<ToolGroup | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const toolPresets = useWorkspace((s) => s.toolPresets);
  const toolDefaultPresets = useWorkspace((s) => s.toolDefaultPresets);
  const favoriteTools = useWorkspace((s) => s.favoriteTools);
  const toggleFavoriteTool = useWorkspace((s) => s.toggleFavoriteTool);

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
      className="flex flex-col items-center gap-0.5 border-r border-border bg-surface px-1.5 py-2"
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
        const hasPresets = tools.some((t) => (toolPresets[t.id]?.length ?? 0) > 0);
        const currentPreset = toolPresets[current]?.find(
          (p) => p.id === toolDefaultPresets[current],
        );
        return (
          <div key={group} className="relative flex">
            <button
              type="button"
              className={`${btn} relative ${active ? 'bg-surface-raised text-accent ring-1 ring-inset ring-accent/40' : ''}`}
              aria-pressed={active}
              aria-label={TOOLS.find((t) => t.id === current)!.label}
              title={`${withShortcut(current, TOOLS.find((t) => t.id === current)!.label)}${currentPreset ? ` · ${currentPreset.name}` : ''}`}
              onClick={() => (active ? setActiveTool(null) : pick(current, group))}
            >
              <ToolIcon tool={current} />
              {currentPreset && (
                <span
                  aria-hidden
                  className="absolute right-1 top-1 size-1.5 rounded-full ring-1 ring-surface"
                  style={{ background: currentPreset.style.color }}
                />
              )}
            </button>
            {(tools.length > 1 || hasPresets) && (
              <button
                type="button"
                aria-label={`More ${label.toLowerCase()} tools`}
                aria-expanded={open === group}
                onClick={() => setOpen(open === group ? null : group)}
                className="absolute -bottom-0.5 -right-0.5 grid size-3.5 place-items-end rounded-sm p-px text-fg-muted/60 hover:bg-surface-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              >
                <Chevron />
              </button>
            )}
            {open === group && (
              <ul
                role="menu"
                aria-label={label}
                className="absolute left-11 top-0 z-40 max-h-[70vh] w-60 overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-menu"
              >
                <li className="px-3 py-1.5 text-xs font-medium text-fg-muted">{label}</li>
                {tools.map((t) => (
                  <li key={t.id}>
                    <div className="flex items-center">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => pick(t.id, group)}
                        className={`flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-raised ${
                          t.id === activeTool ? 'text-accent' : ''
                        }`}
                      >
                        <ToolIcon tool={t.id} />
                        <span className="flex-1 truncate">{t.label}</span>
                        {shortcutOf(t.id) && (
                          <span className="text-xs text-fg-muted">{shortcutOf(t.id)}</span>
                        )}
                      </button>
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={favoriteTools.includes(t.id)}
                        aria-label={
                          favoriteTools.includes(t.id)
                            ? `Remove ${t.label} from favorites`
                            : `Add ${t.label} to favorites`
                        }
                        title={
                          favoriteTools.includes(t.id)
                            ? 'Remove from favorites toolbar'
                            : 'Add to favorites toolbar'
                        }
                        onClick={() => toggleFavoriteTool(t.id)}
                        className={`mr-2 grid size-8 place-items-center rounded-md hover:bg-surface-raised ${
                          favoriteTools.includes(t.id)
                            ? 'text-accent'
                            : 'text-fg-muted hover:text-fg'
                        }`}
                      >
                        <ToolIcon tool="star" />
                      </button>
                    </div>
                    <ToolPresetRows tool={t.id} label={t.label} onPick={() => pick(t.id, group)} />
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
            <span aria-hidden className="absolute bottom-0.5 left-1 text-2xs font-bold">
              {magnetMode === 'strong' ? 'S' : 'W'}
            </span>
          )}
        </button>
        <button
          type="button"
          aria-label="Magnet mode"
          aria-expanded={magnetMenu}
          onClick={() => setMagnetMenu((o) => !o)}
          className="absolute -bottom-0.5 -right-0.5 grid size-3.5 place-items-end rounded-sm p-px text-fg-muted/60 hover:bg-surface-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Chevron />
        </button>
        {magnetMenu && (
          <ul
            role="menu"
            aria-label="Magnet mode"
            className="absolute left-11 top-0 z-40 w-64 rounded-lg border border-border bg-surface py-1 shadow-menu"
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
                  className={`flex w-full flex-col px-3 py-2 text-left text-sm hover:bg-surface-raised ${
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
