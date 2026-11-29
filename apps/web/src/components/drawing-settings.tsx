'use client';

import { useRef, useState } from 'react';
import {
  TOOLS,
  toolCapabilities,
  type Drawing,
  type DrawingLevel,
  type DrawingOptions,
  type DrawingPatch,
  type DrawingStyle,
  INTERVAL_KINDS,
  type IntervalKind,
} from '@repo/chart-core';
import { useModal } from '@/lib/use-modal';
import { useWorkspace } from '@/lib/store';
import { DRAWING_COLORS } from './drawing-properties';

type Tab = 'style' | 'text' | 'levels' | 'coordinates' | 'visibility';

const KIND_LABEL: Record<IntervalKind, string> = {
  minutes: 'Minutes (1m–30m)',
  hours: 'Hours (1h–4h)',
  days: 'Days',
  weeks: 'Weeks',
  months: 'Months',
};

const field =
  'h-8 rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent';

/** `datetime-local` value (local time) ↔ UNIX seconds. */
function toLocalInput(t: number): string {
  const d = new Date(t * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const fromLocalInput = (v: string) => Math.floor(new Date(v).getTime() / 1000);

/**
 * Every setting of one drawing, applied live (Cancel restores what it was): style and fill,
 * extension, labels, text, Fibonacci/Gann levels and the exact point coordinates.
 */
export function DrawingSettings({ id, onClose }: { id: string; onClose: () => void }) {
  const chart = useWorkspace((s) => s.chart);
  const ticker = useWorkspace((s) => s.ticker);
  const d = useWorkspace((s) => s.drawings[s.ticker]?.find((x) => x.id === id));
  const setDrawingStyle = useWorkspace((s) => s.setDrawingStyle);
  // What Cancel puts back.
  const [original] = useState<Drawing | undefined>(() => (d ? structuredClone(d) : undefined));
  const [tab, setTab] = useState<Tab>('style');
  const ref = useRef<HTMLFormElement>(null);
  const cancel = () => {
    if (chart && original) {
      chart.updateDrawing(id, {
        style: original.style,
        text: original.text,
        options: original.options,
        points: original.points,
      });
    }
    onClose();
  };
  useModal(ref, cancel);
  if (!chart || !d || !original) return null;

  const caps = toolCapabilities(d.tool);
  const title = TOOLS.find((t) => t.id === d.tool)?.label ?? 'Drawing';
  const opts: DrawingOptions = d.options ?? {};
  const patch = (p: DrawingPatch) => chart.updateDrawing(id, p);
  const setOpt = (o: Partial<DrawingOptions>) => patch({ options: { ...opts, ...o } });
  const setStyle = (s: Partial<DrawingStyle>) => patch({ style: { ...d.style, ...s } });
  const levels: DrawingLevel[] =
    opts.levels ?? caps.levels?.map((value) => ({ value, enabled: true })) ?? [];
  const setLevels = (l: DrawingLevel[]) => setOpt({ levels: l });

  const tabs: [Tab, string][] = [
    ['style', 'Style'],
    // Text tools edit their text; every other tool can carry a note shown beside it.
    ['text', caps.text ? 'Text' : 'Note'],
    ...(caps.levels ? ([['levels', 'Levels']] as [Tab, string][]) : []),
    ['coordinates', 'Coordinates'],
    ['visibility', 'Visibility'],
  ];

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40"
      onMouseDown={(e) => e.target === e.currentTarget && cancel()}
    >
      <form
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={`${title} settings`}
        onSubmit={(e) => {
          e.preventDefault();
          setDrawingStyle(d.style); // the next drawings start from this style
          onClose();
        }}
        className="flex max-h-[85dvh] w-[min(420px,94vw)] flex-col rounded-lg border border-border bg-surface shadow-2xl"
      >
        <h2 className="px-5 pt-4 text-lg font-semibold">{title}</h2>
        <div
          role="tablist"
          aria-label="Settings"
          className="flex gap-1 border-b border-border px-4 pt-2"
        >
          {tabs.map(([t, label]) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`px-2.5 py-1.5 text-sm ${
                tab === t ? 'border-b-2 border-accent text-fg' : 'text-fg-muted hover:text-fg'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-sm">
          {tab === 'style' && (
            <div className="grid gap-3">
              <Row label="Line">
                <ColorPicker
                  label="Line color"
                  value={d.style.color}
                  onChange={(color) => setStyle({ color })}
                />
                <select
                  aria-label="Line width"
                  value={d.style.width}
                  onChange={(e) =>
                    setStyle({ width: Number(e.target.value) as DrawingStyle['width'] })
                  }
                  className={field}
                >
                  {[1, 2, 3, 4].map((w) => (
                    <option key={w} value={w}>
                      {w}px
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Line style"
                  value={d.style.dash}
                  onChange={(e) => setStyle({ dash: e.target.value as DrawingStyle['dash'] })}
                  className={field}
                >
                  <option value="solid">Solid</option>
                  <option value="dashed">Dashed</option>
                  <option value="dotted">Dotted</option>
                </select>
              </Row>
              {caps.fill && (
                <Row label="Fill">
                  <ColorPicker
                    label="Fill color"
                    value={opts.fillColor ?? d.style.color}
                    onChange={(fillColor) => setOpt({ fillColor })}
                  />
                  <input
                    type="range"
                    aria-label="Fill opacity"
                    min={0}
                    max={100}
                    value={Math.round((opts.fillOpacity ?? 0.12) * 100)}
                    onChange={(e) => setOpt({ fillOpacity: Number(e.target.value) / 100 })}
                    className="w-28"
                  />
                  <span className="w-10 text-right text-xs text-fg-muted tabular-nums">
                    {Math.round((opts.fillOpacity ?? 0.12) * 100)}%
                  </span>
                </Row>
              )}
              {caps.extend && (
                <Row label="Extend">
                  <Check
                    label="Left"
                    checked={opts.extendLeft ?? d.tool === 'extended-line'}
                    onChange={(extendLeft) => setOpt({ extendLeft })}
                  />
                  <Check
                    label="Right"
                    checked={opts.extendRight ?? (d.tool === 'ray' || d.tool === 'extended-line')}
                    onChange={(extendRight) => setOpt({ extendRight })}
                  />
                </Row>
              )}
              {caps.profile && (
                <>
                  <Row label="Rows">
                    <input
                      type="number"
                      aria-label="Rows"
                      min={4}
                      max={200}
                      value={opts.profileRows ?? 24}
                      onChange={(e) => {
                        const v = e.target.valueAsNumber;
                        if (Number.isFinite(v))
                          setOpt({ profileRows: Math.round(Math.min(200, Math.max(4, v))) });
                      }}
                      className={`${field} w-20`}
                    />
                  </Row>
                  <Row label="Value area">
                    <input
                      type="number"
                      aria-label="Value area %"
                      min={10}
                      max={100}
                      value={opts.valueArea ?? 70}
                      onChange={(e) => {
                        const v = e.target.valueAsNumber;
                        if (Number.isFinite(v))
                          setOpt({ valueArea: Math.min(100, Math.max(10, v)) });
                      }}
                      className={`${field} w-20`}
                    />
                    <span className="text-xs text-fg-muted">%</span>
                  </Row>
                  <Row label="Width">
                    <input
                      type="range"
                      aria-label="Profile width"
                      min={5}
                      max={100}
                      value={opts.profileWidth ?? 30}
                      onChange={(e) => setOpt({ profileWidth: Number(e.target.value) })}
                      className="w-28"
                    />
                    <span className="w-10 text-right text-xs text-fg-muted tabular-nums">
                      {opts.profileWidth ?? 30}%
                    </span>
                  </Row>
                  <Row label="POC">
                    <Check
                      label="Extend right"
                      checked={!!opts.extendRight}
                      onChange={(extendRight) => setOpt({ extendRight })}
                    />
                  </Row>
                </>
              )}
              {caps.labels && (
                <Row label="Labels">
                  <Check
                    label="Show prices and levels"
                    checked={opts.showLabels !== false}
                    onChange={(showLabels) => setOpt({ showLabels })}
                  />
                </Row>
              )}
              <Row label="Lock">
                <Check
                  label="Prevent moving"
                  checked={!!d.locked}
                  onChange={(locked) => patch({ locked })}
                />
              </Row>
            </div>
          )}

          {tab === 'text' && (
            <div className="grid gap-3">
              {!caps.text && (
                <p className="text-xs text-fg-muted">
                  A note shown beside the drawing (and in the Objects list).
                </p>
              )}
              <textarea
                aria-label={caps.text ? 'Text' : 'Note'}
                placeholder={caps.text ? '' : 'Why this level matters…'}
                value={d.text ?? ''}
                maxLength={500}
                rows={3}
                onChange={(e) => patch({ text: e.target.value })}
                className="w-full rounded-md border border-border bg-bg p-2 outline-none focus:border-accent"
              />
              <Row label="Font">
                <select
                  aria-label="Font size"
                  value={opts.fontSize ?? 12}
                  onChange={(e) => setOpt({ fontSize: Number(e.target.value) })}
                  className={field}
                >
                  {[10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 40].map((s) => (
                    <option key={s} value={s}>
                      {s}px
                    </option>
                  ))}
                </select>
                <ColorPicker
                  label="Text color"
                  value={opts.textColor ?? d.style.color}
                  onChange={(textColor) => setOpt({ textColor })}
                />
              </Row>
              <Row label="Align">
                <Segmented
                  label="Horizontal alignment"
                  value={opts.textAlign ?? (d.tool === 'text' ? 'right' : 'center')}
                  options={[
                    ['left', 'Left'],
                    ['center', 'Center'],
                    ['right', 'Right'],
                  ]}
                  onChange={(textAlign) => setOpt({ textAlign })}
                />
              </Row>
              <Row label="">
                <Segmented
                  label="Vertical alignment"
                  value={opts.textVAlign ?? (d.tool === 'text' ? 'middle' : 'top')}
                  options={[
                    ['top', 'Top'],
                    ['middle', 'Middle'],
                    ['bottom', 'Bottom'],
                  ]}
                  onChange={(textVAlign) => setOpt({ textVAlign })}
                />
              </Row>
            </div>
          )}

          {tab === 'levels' && (
            <div className="grid gap-1.5">
              {(d.tool === 'fib-retracement' || d.tool === 'fib-extension') && (
                <div className="mb-2">
                  <Check
                    label="Levels based on log scale"
                    checked={!!opts.logLevels}
                    onChange={(logLevels) => setOpt({ logLevels })}
                  />
                </div>
              )}
              {levels.map((l, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={`Show level ${l.value}`}
                    checked={l.enabled}
                    onChange={(e) =>
                      setLevels(
                        levels.map((x, k) => (k === i ? { ...x, enabled: e.target.checked } : x)),
                      )
                    }
                  />
                  <input
                    type="number"
                    step="any"
                    aria-label={`Level ${i + 1} value`}
                    value={l.value}
                    onChange={(e) => {
                      const value = e.target.valueAsNumber;
                      if (Number.isFinite(value))
                        setLevels(levels.map((x, k) => (k === i ? { ...x, value } : x)));
                    }}
                    className={`${field} w-28 font-mono`}
                  />
                  <ColorPicker
                    label={`Level ${i + 1} color`}
                    value={l.color ?? d.style.color}
                    onChange={(color) =>
                      setLevels(levels.map((x, k) => (k === i ? { ...x, color } : x)))
                    }
                  />
                  <button
                    type="button"
                    aria-label={`Remove level ${l.value}`}
                    onClick={() => setLevels(levels.filter((_, k) => k !== i))}
                    className="ml-auto rounded px-2 text-fg-muted hover:bg-surface-raised hover:text-down"
                  >
                    ×
                  </button>
                </div>
              ))}
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  disabled={levels.length >= 24}
                  onClick={() => setLevels([...levels, { value: 1.618, enabled: true }])}
                  className="h-8 rounded-md border border-border px-3 hover:bg-surface-raised disabled:opacity-40"
                >
                  Add level
                </button>
                <button
                  type="button"
                  onClick={() => setOpt({ levels: undefined })}
                  className="h-8 rounded-md px-3 text-fg-muted hover:bg-surface-raised hover:text-fg"
                >
                  Reset to defaults
                </button>
              </div>
            </div>
          )}

          {tab === 'visibility' && (
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-fg-muted">Show this drawing on</legend>
              {INTERVAL_KINDS.map((k) => {
                const on = opts.visibleOn ?? [...INTERVAL_KINDS];
                return (
                  <Check
                    key={k}
                    label={KIND_LABEL[k]}
                    checked={on.includes(k)}
                    onChange={(v) => {
                      const next = v ? [...on, k] : on.filter((x) => x !== k);
                      // All kinds = no limit (stored as absent).
                      setOpt({
                        visibleOn:
                          next.length === INTERVAL_KINDS.length
                            ? undefined
                            : INTERVAL_KINDS.filter((x) => next.includes(x)),
                      });
                    }}
                  />
                );
              })}
            </fieldset>
          )}

          {tab === 'coordinates' && (
            <div className="grid gap-2">
              {d.points.map((p, i) => (
                <div key={i} className="grid grid-cols-[4.5rem_1fr_1fr] items-center gap-2">
                  <span className="text-fg-muted">Point {i + 1}</span>
                  <input
                    type="number"
                    step="any"
                    aria-label={`Point ${i + 1} price`}
                    value={Number(p.price.toPrecision(10))}
                    onChange={(e) => {
                      const price = e.target.valueAsNumber;
                      if (Number.isFinite(price))
                        patch({ points: d.points.map((q, k) => (k === i ? { ...q, price } : q)) });
                    }}
                    className={`${field} font-mono`}
                  />
                  <input
                    type="datetime-local"
                    aria-label={`Point ${i + 1} time`}
                    value={toLocalInput(p.time)}
                    onChange={(e) => {
                      const time = fromLocalInput(e.target.value);
                      if (Number.isFinite(time))
                        patch({ points: d.points.map((q, k) => (k === i ? { ...q, time } : q)) });
                    }}
                    className={field}
                  />
                </div>
              ))}
              <p className="text-xs text-fg-muted">Times are in your local time zone · {ticker}</p>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
          <button
            type="button"
            onClick={cancel}
            className="h-8 rounded-md border border-border px-4 text-sm hover:bg-surface-raised"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="h-8 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
          >
            OK
          </button>
        </div>
      </form>
    </div>
  );
}

/** A small row of mutually exclusive buttons (alignment pickers). */
function Segmented<T extends string>(props: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      className="inline-flex rounded-md border border-border"
    >
      {props.options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={props.value === v}
          onClick={() => props.onChange(v)}
          className={`h-7 px-2.5 text-xs first:rounded-l-md last:rounded-r-md ${
            props.value === v ? 'bg-accent text-accent-fg' : 'hover:bg-surface-raised'
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_1fr] items-center gap-2">
      <span className="text-fg-muted">{label}</span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="inline-flex items-center gap-1.5">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      {props.label}
    </label>
  );
}

/** Palette swatches plus any color. */
function ColorPicker(props: { label: string; value: string; onChange: (c: string) => void }) {
  const hex = /^#[0-9a-f]{6}$/i.test(props.value) ? props.value : '#2f8cf0';
  return (
    <span className="inline-flex items-center gap-1" role="group" aria-label={props.label}>
      {DRAWING_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          aria-label={`${props.label} ${c}`}
          aria-pressed={props.value === c}
          onClick={() => props.onChange(c)}
          className={`size-4 rounded-full border-2 ${props.value === c ? 'border-fg' : 'border-transparent'}`}
          style={{ background: c }}
        />
      ))}
      <input
        type="color"
        aria-label={`${props.label} (custom)`}
        value={hex}
        onChange={(e) => props.onChange(e.target.value)}
        className="h-5 w-6 cursor-pointer rounded border border-border bg-transparent p-0"
      />
    </span>
  );
}
