'use client';

import { useEffect, useRef, useState } from 'react';
import type { ScaleMode } from '@repo/chart-core';
import { useWorkspace } from '@/lib/store';
import { UiIcon } from './ui-icons';

const MODES: { mode: ScaleMode; label: string; short: string }[] = [
  { mode: 'normal', label: 'Linear (auto)', short: 'Auto' },
  { mode: 'log', label: 'Logarithmic', short: 'Log' },
  { mode: 'percent', label: 'Percent', short: '%' },
  { mode: 'indexed', label: 'Indexed to 100', short: '100' },
];

/** Price scale of the active chart: mode and inversion. */
export function ScaleMenu() {
  const scale = useWorkspace((s) => s.charts.find((c) => c.id === s.activeChart)?.scale);
  // Comparing forces a percent axis (chart-core: every series starts at 0%).
  const comparing = useWorkspace(
    (s) => (s.charts.find((c) => c.id === s.activeChart)?.compare.length ?? 0) > 0,
  );
  const setScale = useWorkspace((s) => s.setScale);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    // Escape closes it too, wherever focus is.
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  if (!scale) return null;
  const current = comparing
    ? { mode: 'percent' as const, label: 'Percent (while comparing)', short: '%' }
    : (MODES.find((m) => m.mode === scale.mode) ?? MODES[0]!);
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label={`Price scale: ${current.label}${scale.invert ? ', inverted' : ''}`}
        title={comparing ? 'Comparing symbols: the axis shows percent change' : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-sm text-fg-muted hover:bg-surface-raised hover:text-fg"
      >
        {current.short}
        {scale.invert && <UiIcon name="flip" size={14} />}
        <UiIcon name="chevron-down" size={12} />
      </button>
      {open && (
        <ul
          role="menu"
          aria-label="Price scale"
          className="absolute left-0 top-9 z-40 w-48 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto max-md:max-h-[75dvh] max-md:overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-menu"
        >
          {MODES.map((m) => (
            <li key={m.mode}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={m.mode === scale.mode}
                onClick={() => {
                  setScale({ ...scale, mode: m.mode });
                  setOpen(false);
                }}
                className={`w-full px-3 py-2 text-left text-sm hover:bg-surface-raised ${m.mode === scale.mode ? 'text-accent' : ''}`}
              >
                {m.label}
              </button>
            </li>
          ))}
          <li className="mt-1 border-t border-border pt-1">
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={scale.invert}
              onClick={() => {
                setScale({ ...scale, invert: !scale.invert });
                setOpen(false);
              }}
              className="w-full px-3 py-2 text-left text-sm hover:bg-surface-raised"
            >
              <span className="inline-flex items-center gap-2">
                <span className="w-4">{scale.invert && <UiIcon name="check" size={14} />}</span>
                Invert scale
              </span>
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
