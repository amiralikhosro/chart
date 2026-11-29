'use client';

import { useRef, useState } from 'react';
import type { SeriesStyle } from '@repo/chart-core';
import { resolveColor } from '@/lib/css-color';
import { useWorkspace } from '@/lib/store';
import { useModal } from '@/lib/use-modal';

const CANDLE_KINDS = new Set(['candles', 'heikin-ashi', 'range', 'hollow-candles']);
const LINE_KINDS = new Set(['line', 'line-markers', 'step-line', 'area']);

/** `rgba(r, g, b, a)` (or any CSS color) → `#rrggbb` for a color input. */
function toHex(color: string): string {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(resolveColor(color));
  if (!m) return '#888888';
  return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
}

const token = (name: string) =>
  toHex(getComputedStyle(document.documentElement).getPropertyValue(name).trim());

/**
 * Look of the price series (opened by double-clicking a bar): up/down colors, bodies,
 * borders and wicks for candles; color and width for lines. Edits apply live; Cancel
 * restores what was there.
 */
export function SeriesSettings({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const kind = useWorkspace((s) => s.seriesKind);
  const style = useWorkspace((s) => s.seriesStyle);
  const setStyle = useWorkspace((s) => s.setSeriesStyle);
  const gridLines = useWorkspace((s) => s.gridLines);
  const setGridLines = useWorkspace((s) => s.setGridLines);
  const [original] = useState(style);
  const [originalGrid] = useState(gridLines);
  const [tab, setTab] = useState<'symbol' | 'canvas'>('symbol');
  const cancel = () => {
    setStyle(original);
    setGridLines(originalGrid);
    onClose();
  };
  useModal(ref, cancel);

  const patch = (p: Partial<SeriesStyle>) => setStyle({ ...style, ...p });
  const candle = CANDLE_KINDS.has(kind);
  const line = LINE_KINDS.has(kind);
  const upDown = !line;

  const color = (
    label: string,
    value: string | undefined,
    fallback: string,
    key: keyof SeriesStyle,
  ) => (
    <label className="flex items-center justify-between gap-3">
      <span>{label}</span>
      <input
        type="color"
        aria-label={label}
        value={value ? toHex(value) : token(fallback)}
        onChange={(e) => patch({ [key]: e.target.value })}
        className="h-7 w-12 cursor-pointer rounded border border-border bg-transparent"
      />
    </label>
  );
  const check = (label: string, checked: boolean, key: keyof SeriesStyle, disabled = false) => (
    <label className={`flex items-center gap-2 ${disabled ? 'opacity-50' : ''}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => patch({ [key]: e.target.checked })}
      />
      {label}
    </label>
  );

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40"
      onMouseDown={(e) => e.target === e.currentTarget && cancel()}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Chart settings"
        className="w-[min(360px,94vw)] rounded-lg border border-border bg-surface p-5 text-sm shadow-2xl"
      >
        <h2 className="mb-3 text-base font-semibold">Chart settings</h2>
        <div
          role="tablist"
          aria-label="Settings sections"
          className="mb-4 flex gap-1 border-b border-border"
        >
          {(
            [
              ['symbol', 'Symbol'],
              ['canvas', 'Canvas'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={`-mb-px border-b-2 px-3 py-1.5 ${
                tab === k
                  ? 'border-accent text-fg'
                  : 'border-transparent text-fg-muted hover:text-fg'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'canvas' && (
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-fg-muted">Grid lines</legend>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={gridLines.vert}
                onChange={(e) => setGridLines({ ...gridLines, vert: e.target.checked })}
              />
              Vertical
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={gridLines.horz}
                onChange={(e) => setGridLines({ ...gridLines, horz: e.target.checked })}
              />
              Horizontal
            </label>
          </fieldset>
        )}
        <div className={tab === 'symbol' ? 'grid gap-3' : 'hidden'}>
          {upDown && color('Up color', style.upColor, '--color-up', 'upColor')}
          {upDown && color('Down color', style.downColor, '--color-down', 'downColor')}
          {line && color('Line color', style.lineColor, '--color-accent', 'lineColor')}
          {line && (
            <label className="flex items-center justify-between gap-3">
              <span>Line width</span>
              <select
                aria-label="Line width"
                value={style.lineWidth ?? 2}
                onChange={(e) => patch({ lineWidth: Number(e.target.value) as 1 | 2 | 3 | 4 })}
                className="h-7 rounded border border-border bg-surface px-2"
              >
                {[1, 2, 3, 4].map((w) => (
                  <option key={w} value={w}>
                    {w}px
                  </option>
                ))}
              </select>
            </label>
          )}
          {candle && (
            <fieldset className="grid gap-2 border-t border-border pt-3">
              <legend className="sr-only">Candle parts</legend>
              {check('Body', style.bodyVisible !== false, 'bodyVisible')}
              {check(
                'Borders',
                style.bodyVisible === false || (style.borderVisible ?? kind === 'hollow-candles'),
                'borderVisible',
                style.bodyVisible === false,
              )}
              {check('Wick', style.wickVisible !== false, 'wickVisible')}
            </fieldset>
          )}
          {!candle && !line && !upDown && (
            <p className="text-fg-muted">No options for this chart type.</p>
          )}
        </div>
        <div className="mt-5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setStyle({});
              setGridLines({ vert: true, horz: true });
            }}
            className="mr-auto text-xs text-fg-muted underline-offset-2 hover:text-fg hover:underline"
          >
            Reset to defaults
          </button>
          <button
            type="button"
            onClick={cancel}
            className="h-8 rounded-md border border-border px-3 hover:bg-surface-raised"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md bg-accent px-3 font-medium text-accent-fg hover:bg-accent/90"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}
