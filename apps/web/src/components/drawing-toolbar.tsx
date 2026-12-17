'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { TOOL_GROUPS, TOOLS, type ToolGroup, type ToolId } from '@repo/chart-core';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspace } from '@/lib/store';
import { patchDrawings } from '@/lib/drawing-actions';
import { presetPatch, type ToolPreset } from '@/lib/drawing-presets';
import { shortcutOf } from '@/lib/shortcuts';
import { ToolIcon } from './tool-icons';
import { UiIcon } from './ui-icons';

/** "Trend line (Alt+T)". */
const withShortcut = (tool: ToolId, label: string) => {
  const k = shortcutOf(tool);
  return k ? `${label} (${k})` : label;
};

const focusRing =
  'focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';
const ease = 'transition-colors duration-[var(--duration-ui)] ease-[var(--ease-out)]';

/** Shorter names where the group's own doesn't fit under its icon. */
const CAPTION: Partial<Record<ToolGroup, string>> = { annotation: 'Notes' };

/** Space between an open menu and the window's edges. */
const EDGE = 8;

/**
 * One entry of the rail, the same shape for all: the icon does the thing, the full-height
 * arrow beside it opens the menu, and the name below never changes, so a group is found in
 * the same place whichever of its tools the icon shows.
 */
function RailItem(props: {
  caption: string;
  /** Accessible name and tooltip of the icon button. */
  label: string;
  title: string;
  icon: ReactNode;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  menu?: { label: string; open: boolean; onToggle: () => void; content: ReactNode };
}) {
  const { menu, active } = props;
  const item = useRef<HTMLDivElement>(null);
  return (
    <div ref={item} className="w-full">
      <div
        className={`group flex h-8 w-full rounded-md ${ease} ${
          active
            ? 'bg-surface-raised text-accent ring-1 ring-inset ring-accent/40'
            : menu?.open
              ? 'bg-surface-raised text-fg'
              : 'text-fg-muted hover:bg-surface-raised hover:text-fg'
        } ${props.disabled ? 'pointer-events-none opacity-40' : ''}`}
      >
        <button
          type="button"
          aria-pressed={active}
          aria-label={props.label}
          title={props.title}
          disabled={props.disabled}
          onClick={props.onClick}
          // With a menu, icon and arrow sit together in the middle of the entry.
          className={`relative grid min-w-0 flex-1 items-center rounded-md ${
            menu ? 'justify-items-end pr-0.5' : 'justify-items-center'
          } ${focusRing}`}
        >
          {props.icon}
        </button>
        {menu && (
          <button
            type="button"
            aria-label={menu.label}
            title={menu.label}
            aria-haspopup="menu"
            aria-expanded={menu.open}
            onClick={menu.onToggle}
            className={`grid w-6 shrink-0 items-center justify-items-start rounded-md pl-0.5 ${ease} hover:bg-border hover:text-fg ${
              menu.open ? 'bg-border text-fg' : ''
            } ${focusRing}`}
          >
            <UiIcon name="chevron-right" size={14} />
          </button>
        )}
      </div>
      <span
        aria-hidden
        className={`block truncate pt-0.5 text-center text-2xs leading-tight ${
          active ? 'text-accent' : 'text-fg-muted'
        }`}
      >
        {props.caption}
      </span>
      {menu?.open && <Flyout anchor={item}>{menu.content}</Flyout>}
    </div>
  );
}

/** A rail menu: beside its entry, moved up as far as needed to fit in the window. */
function Flyout(props: { anchor: React.RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const { anchor } = props;
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const menu = ref.current;
      if (!a || !menu) return;
      const top = Math.min(a.top, window.innerHeight - EDGE - menu.offsetHeight);
      setAt({ left: a.right + EDGE, top: Math.max(EDGE, top) });
    };
    place();
    window.addEventListener('resize', place);
    // The rail scrolls on short windows: the menu follows its entry.
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor]);
  return (
    <div
      ref={ref}
      // Fixed: the rail scrolls on short windows and would cut an absolute menu off.
      style={{
        left: at?.left ?? 0,
        top: at?.top ?? 0,
        maxHeight: `calc(100dvh - ${2 * EDGE}px)`,
        visibility: at ? 'visible' : 'hidden',
      }}
      className="fixed z-40 w-64 overflow-y-auto rounded-lg border border-border bg-surface py-1 text-fg shadow-menu"
    >
      {props.children}
    </div>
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

/** Left vertical toolbar: cursor, one entry per tool group (shows the last tool used), magnet. */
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
  const [lastInGroup, setLastInGroup] = useState<Partial<Record<ToolGroup, ToolId>>>({});
  /** One menu at a time. */
  const [open, setOpen] = useState<ToolGroup | 'magnet' | null>(null);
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

  // However a tool was picked (menu, shortcut, favorites), its group keeps showing it after
  // the drawing is done, instead of jumping back to another icon.
  useEffect(() => {
    const group = TOOLS.find((t) => t.id === activeTool)?.group;
    if (group && activeTool) setLastInGroup((m) => ({ ...m, [group]: activeTool }));
  }, [activeTool]);

  const pick = (tool: ToolId) => {
    setActiveTool(tool);
    setOpen(null);
  };
  const toggleMenu = (menu: ToolGroup | 'magnet') => setOpen((o) => (o === menu ? null : menu));

  return (
    <nav
      ref={root}
      aria-label="Drawing tools"
      className="flex min-h-0 w-[4.25rem] flex-col items-center gap-1 overflow-y-auto overflow-x-hidden border-r border-border bg-surface px-1 py-2 [scrollbar-width:none]"
    >
      <RailItem
        caption="Cursor"
        label="Cursor"
        title="Cursor (Esc)"
        icon={<ToolIcon tool="cursor" />}
        active={activeTool === null}
        onClick={() => setActiveTool(null)}
      />
      <span className="my-1 h-px w-10 shrink-0 bg-border" aria-hidden />
      {TOOL_GROUPS.map(({ group, label }) => {
        const tools = TOOLS.filter((t) => t.group === group);
        const active = tools.some((t) => t.id === activeTool);
        const current = active ? activeTool! : (lastInGroup[group] ?? tools[0]!.id);
        const currentLabel = TOOLS.find((t) => t.id === current)!.label;
        const hasPresets = tools.some((t) => (toolPresets[t.id]?.length ?? 0) > 0);
        const currentPreset = toolPresets[current]?.find(
          (p) => p.id === toolDefaultPresets[current],
        );
        return (
          <RailItem
            key={group}
            caption={CAPTION[group] ?? label}
            label={currentLabel}
            title={`${withShortcut(current, currentLabel)}${currentPreset ? ` · ${currentPreset.name}` : ''}`}
            active={active}
            onClick={() => (active ? setActiveTool(null) : pick(current))}
            icon={
              <>
                <ToolIcon tool={current} />
                {currentPreset && (
                  <span
                    aria-hidden
                    className="absolute right-0.5 top-1 size-1.5 rounded-full ring-1 ring-surface"
                    style={{ background: currentPreset.style.color }}
                  />
                )}
              </>
            }
            menu={
              tools.length > 1 || hasPresets
                ? {
                    label: `More ${label.toLowerCase()} tools`,
                    open: open === group,
                    onToggle: () => toggleMenu(group),
                    content: (
                      <ul role="menu" aria-label={label}>
                        <li className="px-3 py-1.5 text-xs font-medium text-fg-muted">{label}</li>
                        {tools.map((t) => {
                          const starred = favoriteTools.includes(t.id);
                          return (
                            <li key={t.id}>
                              <div
                                className={`flex items-center ${t.id === current ? 'bg-surface-raised/60' : ''}`}
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  aria-current={t.id === current || undefined}
                                  onClick={() => pick(t.id)}
                                  className={`flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-surface-raised ${
                                    t.id === activeTool ? 'text-accent' : ''
                                  }`}
                                >
                                  <ToolIcon tool={t.id} />
                                  <span className="flex-1 truncate">{t.label}</span>
                                  {shortcutOf(t.id) && (
                                    <span className="text-xs text-fg-muted">
                                      {shortcutOf(t.id)}
                                    </span>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  role="menuitemcheckbox"
                                  aria-checked={starred}
                                  aria-label={
                                    starred
                                      ? `Remove ${t.label} from favorites`
                                      : `Add ${t.label} to favorites`
                                  }
                                  title={
                                    starred
                                      ? 'Remove from favorites toolbar'
                                      : 'Add to favorites toolbar'
                                  }
                                  onClick={() => toggleFavoriteTool(t.id)}
                                  className={`mr-2 grid size-8 place-items-center rounded-md hover:bg-surface-raised ${
                                    starred ? 'text-accent' : 'text-fg-muted hover:text-fg'
                                  }`}
                                >
                                  <ToolIcon tool="star" />
                                </button>
                              </div>
                              <ToolPresetRows
                                tool={t.id}
                                label={t.label}
                                onPick={() => pick(t.id)}
                              />
                            </li>
                          );
                        })}
                      </ul>
                    ),
                  }
                : undefined
            }
          />
        );
      })}
      <span className="my-1 h-px w-10 shrink-0 bg-border" aria-hidden />
      <RailItem
        caption="Magnet"
        label={`Magnet (${magnetMode})`}
        title={`${magnetMode === 'strong' ? 'Strong' : 'Weak'} magnet: snap points to open/high/low/close. Hold Ctrl/⌘ to invert while drawing.`}
        active={magnet}
        onClick={toggleMagnet}
        icon={
          <>
            <ToolIcon tool="magnet" />
            {magnet && (
              <span aria-hidden className="absolute bottom-0.5 left-1 text-2xs font-bold">
                {magnetMode === 'strong' ? 'S' : 'W'}
              </span>
            )}
          </>
        }
        menu={{
          label: 'Magnet mode',
          open: open === 'magnet',
          onToggle: () => toggleMenu('magnet'),
          content: (
            <ul role="menu" aria-label="Magnet mode">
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
                      setOpen(null);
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
          ),
        }}
      />
      <HideAllButton />
    </nav>
  );
}

/** Hides (or shows again) every drawing on the active chart's symbol. */
function HideAllButton() {
  const chart = useWorkspace((s) => s.chart);
  const list = useWorkspace((s) => s.drawings[s.ticker]);
  const hidden = !!list?.length && list.every((d) => d.hidden);
  const label = hidden ? 'Show all drawings' : 'Hide all drawings';
  return (
    <RailItem
      caption={hidden ? 'Show' : 'Hide'}
      label={label}
      title={label}
      icon={<ToolIcon tool={hidden ? 'eye-off' : 'eye'} />}
      active={hidden}
      disabled={!list?.length}
      onClick={() => {
        for (const d of list ?? []) chart?.updateDrawing(d.id, { hidden: !hidden });
      }}
    />
  );
}
