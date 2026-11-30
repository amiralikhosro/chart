'use client';

import { useEffect, useRef, useState } from 'react';
import { INDICATORS, supports } from '@/lib/indicators';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspace } from '@/lib/store';

export function IndicatorsMenu() {
  const { studies, addStudy, interval } = useWorkspace(
    useShallow((s) => ({ studies: s.studies, addStudy: s.addStudy, interval: s.interval })),
  );
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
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

  // Full names and the short ones users know them by ("RSI", "EMA", "BB").
  const needle = q.trim().toLowerCase();
  const list = INDICATORS.filter(
    (d) =>
      d.name.toLowerCase().includes(needle) ||
      d.short.toLowerCase().includes(needle) ||
      d.id.toLowerCase().includes(needle),
  );

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-fg-muted hover:bg-surface-raised hover:text-fg"
      >
        Indicators
        {studies.length > 0 && (
          <span className="rounded bg-surface-raised px-1 font-mono text-2xs text-fg">
            {studies.length}
          </span>
        )}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Indicators"
          className="absolute left-0 top-9 z-40 w-80 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto max-md:max-h-[75dvh] max-md:overflow-y-auto overflow-hidden rounded-lg border border-border bg-surface shadow-menu"
          onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
        >
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search indicators"
            aria-label="Search indicators"
            className="w-full border-b border-border bg-transparent px-3 py-2 text-sm outline-none placeholder:text-fg-muted"
          />
          <ul className="max-h-80 overflow-y-auto py-1">
            {list.map((d) => {
              const count = studies.filter((x) => x.type === d.id).length;
              const available = supports(d, interval);
              return (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => addStudy(d.id)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-raised"
                  >
                    <span className="flex-1">{d.name}</span>
                    {count > 0 && (
                      <span
                        className="rounded bg-surface-raised px-1 font-mono text-2xs text-fg"
                        aria-label={`${count} on chart`}
                      >
                        {count}
                      </span>
                    )}
                    {!available && <span className="text-2xs text-fg-muted">intraday only</span>}
                    <span className="text-2xs text-fg-muted">
                      {d.pane === 'overlay' ? 'overlay' : 'pane'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
