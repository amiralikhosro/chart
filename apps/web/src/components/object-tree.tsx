'use client';

import { useRef, useState, type MouseEvent } from 'react';
import { TOOLS, type Drawing, type DrawingPatch, type ToolId } from '@repo/chart-core';
import { autoPrecision, formatPrice } from '@/lib/format';
import { patchDrawings, removeDrawings } from '@/lib/drawing-actions';
import { nextSelection } from '@/lib/object-selection';
import { useWorkspace } from '@/lib/store';
import { ToolIcon } from './tool-icons';
import { UiIcon } from './ui-icons';

const LABEL = new Map<ToolId, string>(TOOLS.map((t) => [t.id, t.label]));

/** Compact toolbar / row action control — revealed on row hover. */
const actionBtn =
  'grid size-6 shrink-0 place-items-center rounded text-fg-muted opacity-0 transition-opacity duration-[var(--duration-ui)] ease-[var(--ease-out)] group-hover/row:opacity-50 hover:bg-surface-raised hover:text-fg hover:opacity-100! focus-visible:opacity-100! focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent';
const headerBtn =
  'inline-flex h-6 items-center rounded px-1.5 text-2xs text-fg-muted hover:bg-surface-raised hover:text-fg disabled:opacity-40';

/** Display name: the user's, else the tool's. */
export const drawingName = (d: Pick<Drawing, 'name' | 'tool'>) =>
  d.name?.trim() || LABEL.get(d.tool) || d.tool;

/**
 * Every drawing on the active chart's symbol, in groups: select, rename, hide, lock, delete,
 * move between groups; whole groups can be renamed, hidden, locked or deleted at once.
 */
export function ObjectTree() {
  const chart = useWorkspace((s) => s.chart);
  const ticker = useWorkspace((s) => s.ticker);
  const list = useWorkspace((s) => s.drawings[ticker]) ?? [];
  const selected = useWorkspace((s) => s.selectedDrawing);
  const selectedIds = useWorkspace((s) => s.selectedDrawings);
  const anchor = useRef<string | null>(null);
  const [moveTo, setMoveTo] = useState<string | null>(null); // new group name being typed
  const [confirm, setConfirm] = useState<string | null>(null); // 'all' or a group name
  const [renaming, setRenaming] = useState<{ kind: 'drawing' | 'group'; key: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [newGroup, setNewGroup] = useState<string | null>(null);

  const patch = (ids: string[], p: DrawingPatch) => {
    for (const id of ids) chart?.updateDrawing(id, p);
  };
  const remove = (ids: string[]) => {
    for (const id of ids) chart?.deleteDrawing(id);
  };
  const allHidden = list.length > 0 && list.every((d) => d.hidden);
  const allLocked = list.length > 0 && list.every((d) => d.locked);
  const groups = [...new Set(list.map((d) => d.group).filter((g): g is string => !!g))].sort(
    (a, b) => a.localeCompare(b),
  );
  // Newest first within each section; ungrouped drawings last.
  const sections: { group: string | null; items: Drawing[] }[] = [
    ...groups.map((g) => ({ group: g, items: list.filter((d) => d.group === g).reverse() })),
    { group: null, items: list.filter((d) => !d.group).reverse() },
  ].filter((s) => s.items.length > 0);
  const selectedDrawing = list.find((d) => d.id === selected);
  // Rows in the order they are shown (folded groups hide theirs): Shift-click ranges.
  const order = sections.flatMap((s) =>
    s.group !== null && collapsed.has(s.group) ? [] : s.items.map((d) => d.id),
  );
  const onRowClick = (id: string, e: MouseEvent) => {
    const next = nextSelection(order, selectedIds, anchor.current, id, {
      shift: e.shiftKey,
      toggle: e.ctrlKey || e.metaKey,
    });
    anchor.current = next.anchor;
    chart?.setSelectedDrawings(next.ids);
  };
  const picked = list.filter((d) => selectedIds.includes(d.id));
  const many = picked.length > 1;
  const bulk = (p: (d: Drawing) => Partial<Drawing>) =>
    patchDrawings(
      picked.map((d) => d.id),
      p,
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-0.5 border-b border-border px-2 py-1 text-2xs">
        <span className="truncate font-medium text-fg-muted">
          {list.length} drawing{list.length === 1 ? '' : 's'}
        </span>
        <span className="ml-auto" />
        <button
          type="button"
          disabled={!list.length}
          onClick={() =>
            patch(
              list.map((d) => d.id),
              { hidden: !allHidden },
            )
          }
          className={headerBtn}
        >
          {allHidden ? 'Show all' : 'Hide all'}
        </button>
        <button
          type="button"
          disabled={!list.length}
          onClick={() =>
            patch(
              list.map((d) => d.id),
              { locked: !allLocked },
            )
          }
          className={headerBtn}
        >
          {allLocked ? 'Unlock all' : 'Lock all'}
        </button>
        <button
          type="button"
          disabled={!list.length}
          onClick={() => {
            if (confirm !== 'all') return setConfirm('all');
            remove(list.map((d) => d.id));
            setConfirm(null);
          }}
          onBlur={() => setConfirm(null)}
          className={`${headerBtn} ${confirm === 'all' ? 'font-semibold text-down' : 'hover:text-down'}`}
        >
          {confirm === 'all' ? 'Confirm' : 'Delete all'}
        </button>
      </div>

      {list.length > 0 && (
        <div className="flex items-center gap-1 border-b border-border px-2 py-1 text-2xs">
          {newGroup === null ? (
            <button
              type="button"
              disabled={!selectedDrawing}
              title={
                selectedDrawing
                  ? 'Put the selected drawings in a new group'
                  : 'Select a drawing first'
              }
              onClick={() => setNewGroup('')}
              className={headerBtn}
            >
              + New group
            </button>
          ) : (
            <form
              className="flex flex-1 items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                const name = newGroup.trim().slice(0, 40);
                if (name && picked.length) bulk(() => ({ group: name }));
                setNewGroup(null);
              }}
            >
              <input
                autoFocus
                aria-label="Group name"
                placeholder="Group name"
                value={newGroup}
                maxLength={40}
                onChange={(e) => setNewGroup(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setNewGroup(null)}
                className="h-6 min-w-0 flex-1 rounded border border-border bg-bg px-1.5 text-xs outline-none focus:border-accent"
              />
              <button type="submit" className={headerBtn}>
                Create
              </button>
            </form>
          )}
        </div>
      )}

      {many && (
        <div
          role="toolbar"
          aria-label="Selected drawings"
          className="flex flex-wrap items-center gap-0.5 border-b border-border bg-accent/10 px-2 py-1 text-2xs"
        >
          <span className="font-medium" data-testid="objects-selection">
            {picked.length} selected
          </span>
          <span className="ml-auto" />
          <button
            type="button"
            className={headerBtn}
            onClick={() => bulk(() => ({ hidden: true }))}
          >
            Hide
          </button>
          <button
            type="button"
            className={headerBtn}
            onClick={() => bulk(() => ({ hidden: false }))}
          >
            Show
          </button>
          <button
            type="button"
            className={headerBtn}
            onClick={() => {
              const lock = !picked.every((d) => d.locked);
              bulk(() => ({ locked: lock }));
            }}
          >
            {picked.every((d) => d.locked) ? 'Unlock' : 'Lock'}
          </button>
          {moveTo === null ? (
            <select
              aria-label="Move selected to group"
              value=""
              onChange={(e) => {
                const v = e.target.value;
                if (v === '\u0000new') setMoveTo('');
                else bulk(() => ({ group: v === '\u0000none' ? undefined : v }));
              }}
              className="h-6 rounded border border-border bg-surface px-1 text-2xs"
            >
              <option value="" disabled>
                Move to…
              </option>
              {groups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
              <option value={'\u0000new'}>New group…</option>
              <option value={'\u0000none'}>No group</option>
            </select>
          ) : (
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                const name = moveTo.trim().slice(0, 40);
                if (name) bulk(() => ({ group: name }));
                setMoveTo(null);
              }}
            >
              <input
                autoFocus
                aria-label="New group for selected"
                value={moveTo}
                maxLength={40}
                onChange={(e) => setMoveTo(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setMoveTo(null)}
                className="h-6 w-24 rounded border border-border bg-bg px-1.5 text-xs outline-none focus:border-accent"
              />
              <button type="submit" className={headerBtn}>
                Move
              </button>
            </form>
          )}
          <button
            type="button"
            className={`${headerBtn} hover:text-down`}
            onClick={() => removeDrawings(picked.map((d) => d.id))}
          >
            Delete
          </button>
        </div>
      )}

      {list.length === 0 ? (
        <p className="px-3 py-6 text-center text-sm text-fg-muted">
          No drawings on {ticker.split(':')[1] ?? ticker}. Pick a tool on the left toolbar.
        </p>
      ) : (
        <ul aria-label="Drawings" className="min-h-0 flex-1 overflow-y-auto py-0.5">
          {sections.map(({ group, items }) => {
            const ids = items.map((d) => d.id);
            const key = group ?? '';
            const folded = group !== null && collapsed.has(group);
            const hidden = items.every((d) => d.hidden);
            const locked = items.every((d) => d.locked);
            const rows = items.map((d) => (
              <DrawingRow
                key={d.id}
                d={d}
                selected={selectedIds.includes(d.id)}
                groups={groups}
                renaming={renaming?.kind === 'drawing' && renaming.key === d.id}
                onRename={(start) => setRenaming(start ? { kind: 'drawing', key: d.id } : null)}
                onSelect={(e) => onRowClick(d.id, e)}
                onPatch={(p) => patch([d.id], p)}
                onDelete={() => remove([d.id])}
              />
            ));
            // Ungrouped drawings are plain rows; a group is an item holding its own list.
            if (group === null) return rows;
            return (
              <li key={key} aria-label={`Group ${group}`}>
                <div className="group/row flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-fg-muted">
                  <button
                    type="button"
                    aria-expanded={!folded}
                    aria-label={`${folded ? 'Expand' : 'Collapse'} group ${group}`}
                    onClick={() =>
                      setCollapsed((c) => {
                        const n = new Set(c);
                        if (n.has(group)) n.delete(group);
                        else n.add(group);
                        return n;
                      })
                    }
                    className="grid size-6 place-items-center rounded hover:bg-surface-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <svg
                      width="8"
                      height="8"
                      viewBox="0 0 10 10"
                      aria-hidden
                      className={folded ? '' : 'rotate-90'}
                    >
                      <path
                        d="M3.5 2 7 5 3.5 8"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                  {renaming?.kind === 'group' && renaming.key === group ? (
                    <RenameInput
                      label={`Rename group ${group}`}
                      initial={group}
                      onDone={(name) => {
                        if (name && name !== group) patch(ids, { group: name.slice(0, 40) });
                        setRenaming(null);
                      }}
                    />
                  ) : (
                    <span
                      className="min-w-0 flex-1 truncate normal-case"
                      onDoubleClick={() => setRenaming({ kind: 'group', key: group })}
                      title="Double-click to rename"
                    >
                      {group} <span className="font-normal opacity-70">({items.length})</span>
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={`Rename group ${group}`}
                    onClick={() => setRenaming({ kind: 'group', key: group })}
                    className={actionBtn}
                  >
                    <UiIcon name="edit" size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={`${hidden ? 'Show' : 'Hide'} group ${group}`}
                    onClick={() => patch(ids, { hidden: !hidden })}
                    className={actionBtn}
                  >
                    <ActionIcon kind={hidden ? 'eye-off' : 'eye'} />
                  </button>
                  <button
                    type="button"
                    aria-label={`${locked ? 'Unlock' : 'Lock'} group ${group}`}
                    onClick={() => patch(ids, { locked: !locked })}
                    className={`${actionBtn} ${locked ? 'text-accent opacity-100!' : ''}`}
                  >
                    <ActionIcon kind="lock" />
                  </button>
                  <button
                    type="button"
                    aria-label={
                      confirm === group
                        ? `Confirm deleting group ${group}`
                        : `Delete group ${group}`
                    }
                    onClick={() => {
                      if (confirm !== group) return setConfirm(group);
                      remove(ids);
                      setConfirm(null);
                    }}
                    onBlur={() => setConfirm(null)}
                    className={`${actionBtn} ${confirm === group ? 'text-down opacity-100!' : 'hover:text-down'}`}
                  >
                    <ActionIcon kind="trash" />
                  </button>
                </div>
                {!folded && (
                  <ul
                    aria-label={`${group} drawings`}
                    className="ml-2 border-l border-border/50 pl-0.5"
                  >
                    {rows}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function DrawingRow(props: {
  d: Drawing;
  selected: boolean;
  groups: string[];
  renaming: boolean;
  onRename: (start: boolean) => void;
  onSelect: (e: MouseEvent) => void;
  onPatch: (p: DrawingPatch) => void;
  onDelete: () => void;
}) {
  const { d } = props;
  const name = drawingName(d);
  // Locked stays faintly visible so state is readable without hovering; hide/show/delete wait on hover.
  const lockedAlways = d.locked ? 'opacity-100!' : '';
  return (
    <li
      className={`group/row flex items-center gap-0.5 px-1.5 py-1 text-xs ${
        props.selected ? 'bg-accent/15' : 'hover:bg-surface-raised/50'
      }`}
    >
      <span
        className={`grid size-5 shrink-0 place-items-center ${d.hidden ? 'opacity-40' : ''}`}
        style={{ color: d.style.color }}
      >
        <span className="scale-75 origin-center">
          <ToolIcon tool={d.tool} />
        </span>
      </span>
      {props.renaming ? (
        <RenameInput
          label={`Rename ${name}`}
          initial={d.name ?? ''}
          placeholder={name}
          onDone={(v) => {
            props.onPatch({ name: v.slice(0, 60) || undefined });
            props.onRename(false);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={props.onSelect}
          onDoubleClick={() => props.onRename(true)}
          aria-pressed={props.selected}
          title="Click to select · Shift-click a range · Ctrl/⌘-click to add · double-click to rename"
          className={`min-w-0 flex-1 truncate text-left transition-opacity duration-[var(--duration-ui)] ${
            d.hidden ? 'opacity-40' : ''
          }`}
        >
          {name}
          {d.text ? (
            <span className="text-fg-muted"> · {d.text}</span>
          ) : d.points[0] &&
            d.tool !== 'vertical-line' &&
            d.tool !== 'brush' &&
            d.tool !== 'highlighter' ? (
            <span className="font-mono text-2xs text-fg-muted">
              {' '}
              · {formatPrice(d.points[0].price, autoPrecision(d.points[0].price))}
            </span>
          ) : null}
        </button>
      )}
      <select
        aria-label={`Group of ${name}`}
        value={d.group ?? ''}
        onChange={(e) => props.onPatch({ group: e.target.value || undefined })}
        title="Move to group"
        className={`${actionBtn} w-0 appearance-none overflow-hidden border-0 bg-transparent p-0 text-center text-2xs group-hover/row:w-6 focus-visible:w-6`}
      >
        <option value="">—</option>
        {props.groups.map((g) => (
          <option key={g} value={g}>
            {g}
          </option>
        ))}
      </select>
      <button
        type="button"
        aria-label={`Rename ${name}`}
        onClick={() => props.onRename(true)}
        className={actionBtn}
      >
        <UiIcon name="edit" size={14} />
      </button>
      <button
        type="button"
        aria-label={`${d.hidden ? 'Show' : 'Hide'} ${name}`}
        aria-pressed={!!d.hidden}
        onClick={() => props.onPatch({ hidden: !d.hidden })}
        className={`${actionBtn} ${d.hidden ? 'opacity-100!' : ''}`}
      >
        <ActionIcon kind={d.hidden ? 'eye-off' : 'eye'} />
      </button>
      <button
        type="button"
        aria-label={`${d.locked ? 'Unlock' : 'Lock'} ${name}`}
        aria-pressed={!!d.locked}
        onClick={() => props.onPatch({ locked: !d.locked })}
        className={`${actionBtn} ${d.locked ? 'text-accent' : ''} ${lockedAlways}`}
      >
        <ActionIcon kind="lock" />
      </button>
      <button
        type="button"
        aria-label={`Delete ${name}`}
        onClick={props.onDelete}
        className={`${actionBtn} hover:text-down`}
      >
        <ActionIcon kind="trash" />
      </button>
    </li>
  );
}

/** Smaller 14×14 action glyphs so row buttons stay compact. */
function ActionIcon({ kind }: { kind: 'eye' | 'eye-off' | 'lock' | 'trash' }) {
  return (
    <span className="inline-flex scale-[0.7] origin-center">
      <ToolIcon tool={kind} />
    </span>
  );
}

function RenameInput(props: {
  label: string;
  initial: string;
  placeholder?: string;
  onDone: (value: string) => void;
}) {
  const [v, setV] = useState(props.initial);
  return (
    <input
      autoFocus
      aria-label={props.label}
      value={v}
      placeholder={props.placeholder}
      maxLength={60}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => props.onDone(v.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') props.onDone(v.trim());
        if (e.key === 'Escape') props.onDone(props.initial);
      }}
      className="h-6 min-w-0 flex-1 rounded border border-accent bg-bg px-1.5 text-xs normal-case outline-none"
    />
  );
}
