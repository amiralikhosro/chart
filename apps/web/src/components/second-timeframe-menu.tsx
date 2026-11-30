'use client';

import { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '@/lib/store';
import { symbolOf } from '@/lib/format';
import { SECOND_TF_INTERVALS, higherInterval } from '@/lib/second-timeframe';

/** Two stacked frames: a pane per timeframe (original artwork). */
function PairIcon() {
  return (
    <svg width="18" height="14" viewBox="-1 -1 18 14" aria-hidden>
      <rect
        x="0"
        y="0"
        width="14.5"
        height="5"
        rx="1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <rect
        x="0"
        y="6.5"
        width="14.5"
        height="5"
        rx="1"
        fill="currentColor"
        fillOpacity="0.28"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  );
}

const CHIP =
  'h-8 rounded-md px-1.5 font-mono text-xs tabular-nums transition-colors duration-[var(--duration-ui)] ease-[var(--ease-out)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent';

/**
 * Pins a second timeframe of the active chart's symbol: a linked pane on another interval
 * (crosshair-synced, same symbol). Primary and secondary are labeled on their panes.
 */
export function SecondTimeframeMenu() {
  const secondary = useWorkspace((s) => s.secondary);
  const charts = useWorkspace((s) => s.charts);
  const activeChart = useWorkspace((s) => s.activeChart);
  const grid = useWorkspace((s) => s.grid);
  const enable = useWorkspace((s) => s.enableSecondTimeframe);
  const setSecond = useWorkspace((s) => s.setSecondTimeframe);
  const disable = useWorkspace((s) => s.disableSecondTimeframe);
  const setGrid = useWorkspace((s) => s.setGrid);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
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

  const primary = charts.find((c) => c.id === (secondary?.primary ?? activeChart));
  const second = secondary ? charts.find((c) => c.id === secondary.chart) : undefined;
  const on = secondary !== null && second !== undefined;
  const suggested = primary ? higherInterval(primary.interval) : null;
  const twoPanes = charts.length === 2;

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label="Second timeframe"
        aria-pressed={on}
        aria-expanded={open}
        title="Second timeframe"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm transition-colors duration-[var(--duration-ui)] ease-[var(--ease-out)] hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
          on ? 'text-accent' : 'text-fg-muted hover:text-fg'
        }`}
      >
        <PairIcon />
        {on ? (
          <span className="font-mono tabular-nums" data-testid="second-tf-badge">
            {second.interval}
          </span>
        ) : (
          <span className="hidden xl:inline">2nd TF</span>
        )}
      </button>
      {open && primary && (
        <div
          role="dialog"
          aria-label="Second timeframe"
          className="absolute left-0 top-9 z-40 w-64 max-md:fixed max-md:inset-x-2 max-md:top-12 max-md:w-auto rounded-lg border border-border bg-surface p-2 shadow-menu"
        >
          {on ? (
            <dl className="mb-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 px-1 text-xs">
              <dt className="text-fg-muted">Primary</dt>
              <dd className="font-mono tabular-nums text-fg">
                {symbolOf(primary.ticker)} · {primary.interval}
              </dd>
              <dt className="text-accent">Second</dt>
              <dd className="font-mono tabular-nums text-fg">
                {symbolOf(second.ticker)} · {second.interval}
              </dd>
            </dl>
          ) : (
            <p className="px-1 pb-2 text-xs text-fg-muted">
              Show {symbolOf(primary.ticker)} on another interval beside this chart. Pick one:
            </p>
          )}
          <p className="px-1 pb-1 text-2xs font-medium text-fg-muted">
            {on ? 'Second timeframe' : 'Start with'}
          </p>
          <div role="group" aria-label="Second interval" className="mb-2 grid grid-cols-6 gap-1">
            {SECOND_TF_INTERVALS.map((i) => {
              const picked = on && second.interval === i;
              return (
                <button
                  key={i}
                  type="button"
                  aria-pressed={picked}
                  title={!on && i === suggested ? 'Suggested higher timeframe' : undefined}
                  onClick={() => (on ? setSecond(i) : enable(i))}
                  className={`${CHIP} ${
                    picked
                      ? 'bg-surface-raised text-accent ring-1 ring-inset ring-accent'
                      : !on && i === suggested
                        ? 'text-accent ring-1 ring-inset ring-border hover:bg-surface-raised'
                        : 'text-fg-muted hover:bg-surface-raised hover:text-fg'
                  }`}
                >
                  {i}
                </button>
              );
            })}
          </div>
          {on && twoPanes && (
            <div role="group" aria-label="Pane arrangement" className="mb-2 grid grid-cols-2 gap-1">
              {(
                [
                  ['1x2', 'Side by side'],
                  ['2x1', 'Stacked'],
                ] as const
              ).map(([g, label]) => (
                <button
                  key={g}
                  type="button"
                  aria-pressed={grid === g}
                  onClick={() => setGrid(g)}
                  className={`h-8 rounded-md text-xs ${
                    grid === g
                      ? 'bg-surface-raised text-fg ring-1 ring-inset ring-border'
                      : 'text-fg-muted hover:bg-surface-raised hover:text-fg'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {on ? (
            <>
              <p className="px-1 pb-2 text-2xs text-fg-muted">
                Panes share the symbol and crosshair. Pick a pane to change its own interval.
              </p>
              <button
                type="button"
                onClick={() => {
                  disable();
                  setOpen(false);
                }}
                className="h-8 w-full rounded-md border border-border text-xs text-fg-muted hover:bg-surface-raised hover:text-down"
              >
                {twoPanes ? 'Close second timeframe' : 'Unpin second timeframe'}
              </button>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
