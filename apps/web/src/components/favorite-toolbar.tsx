'use client';

import { useRef } from 'react';
import { TOOLS, type ToolId } from '@repo/chart-core';
import { startFloatDrag } from '@/lib/drag-float';
import { shortcutOf } from '@/lib/shortcuts';
import { useWorkspace } from '@/lib/store';
import { ToolIcon } from './tool-icons';
import { UiIcon } from './ui-icons';

const btn =
  'grid size-9 place-items-center rounded-md text-fg-muted transition-[color,background-color,transform] duration-[var(--duration-ui)] ease-[var(--ease-out)] hover:bg-surface-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-[0.97]';

/** Floating strip of starred drawing tools — drag to reposition. */
export function FavoriteToolbar() {
  const favoriteTools = useWorkspace((s) => s.favoriteTools);
  const activeTool = useWorkspace((s) => s.activeTool);
  const setActiveTool = useWorkspace((s) => s.setActiveTool);
  const toggleFavorite = useWorkspace((s) => s.toggleFavoriteTool);
  const offset = useWorkspace((s) => s.favoritesBarOffset);
  const setOffset = useWorkspace((s) => s.setFavoritesBarOffset);
  const root = useRef<HTMLDivElement>(null);

  if (favoriteTools.length === 0) return null;

  const tools = favoriteTools
    .map((id) => TOOLS.find((t) => t.id === id))
    .filter((t): t is (typeof TOOLS)[number] => !!t);

  if (tools.length === 0) return null;

  return (
    <div
      ref={root}
      role="toolbar"
      aria-label="Favorite drawing tools"
      data-testid="favorite-toolbar"
      style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}
      className="absolute left-3 top-3 z-20 flex w-fit max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-0.5 rounded-xl border border-border bg-surface/95 px-1 py-1 shadow-lg backdrop-blur-sm"
    >
      <button
        type="button"
        aria-label="Move favorites toolbar"
        title="Drag to move"
        onPointerDown={(e) =>
          startFloatDrag(e.nativeEvent, e.currentTarget, offset, setOffset)
        }
        className="grid h-8 w-6 cursor-grab place-items-center rounded-md text-fg-muted active:cursor-grabbing hover:bg-surface-raised hover:text-fg"
      >
        <ToolIcon tool="grip" />
      </button>
      <span className="px-1 text-xs font-medium text-fg-muted" title="Favorite tools">
        <ToolIcon tool="star" />
      </span>
      {tools.map((t) => (
        <div key={t.id} className="group relative">
          <button
            type="button"
            className={`${btn} ${activeTool === t.id ? 'bg-surface-raised text-accent ring-1 ring-inset ring-accent/40' : ''}`}
            aria-pressed={activeTool === t.id}
            aria-label={t.label}
            title={shortcutOf(t.id) ? `${t.label} (${shortcutOf(t.id)})` : t.label}
            onClick={() => setActiveTool(activeTool === t.id ? null : (t.id as ToolId))}
          >
            <ToolIcon tool={t.id} />
          </button>
          <button
            type="button"
            aria-label={`Remove ${t.label} from favorites`}
            title="Remove from favorites"
            onClick={() => toggleFavorite(t.id)}
            className="absolute -right-0.5 -top-0.5 hidden size-5 place-items-center rounded-full bg-surface text-fg-muted ring-1 ring-border group-hover:grid hover:text-down"
          >
            <UiIcon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
