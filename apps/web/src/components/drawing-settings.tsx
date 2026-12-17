'use client';

import { useId, useRef, useState } from 'react';
import { Button } from '@repo/ui';
import {
  DEFAULT_RISK_PERCENT,
  TOOLS,
  backgroundOf,
  defaultFillOpacity,
  effectiveExtension,
  formatAmount,
  mainColorOf,
  mainColorPatch,
  positionSizing,
  toolCapabilities,
  type Drawing,
  type DrawingLevel,
  type DrawingOptions,
  type DrawingPatch,
  type DrawingStyle,
  FRVP_DEFAULTS,
  INTERVAL_KINDS,
  type IntervalKind,
  type ToolId,
} from '@repo/chart-core';
import { themeUpDown } from '@/lib/css-color';
import { useModal } from '@/lib/use-modal';
import { useWorkspace } from '@/lib/store';
import {
  MAX_PRESETS_PER_TOOL,
  presetOf,
  presetPatch,
  type ToolPreset,
} from '@/lib/drawing-presets';
import { ColorPicker } from './color-picker';
import { SettingsTabs, panelId, tabId } from './settings-tabs';
import { UiIcon } from './ui-icons';

type Tab = 'style' | 'text' | 'levels' | 'presets' | 'coordinates' | 'visibility';

const KIND_LABEL: Record<IntervalKind, string> = {
  minutes: 'Minutes (1m–45m)',
  hours: 'Hours (1h–12h)',
  days: 'Days (1D, 3D)',
  weeks: 'Weeks',
  months: 'Months (1M–12M)',
};

const NO_PRESETS: ToolPreset[] = [];

const field =
  'h-9 rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent';
const MAX_LEVELS = 24;
/** One level row: on, ratio, line color, background, remove. */
const LEVEL_ROW = 'grid grid-cols-[1rem_minmax(0,7rem)_2.25rem_1rem_2rem] items-center gap-3';
const NEXT_LEVELS = [1.618, 2, 2.618, 3.618, 4.236, 0.114, 0.05, 1.272, 1.5];
/** Fib time zones are whole bar multiples; Gann fan rays are price:time ratios. */
const NEXT_ZONES = [144, 233, 377, 4, 6, 7, 9, 10, 11, 12];
const NEXT_RAYS = [5, 6, 1 / 5, 1 / 6, 7, 9, 10, 1 / 7, 1.5];
/** A ratio not in the list yet, for "Add level" (so it never adds a hidden duplicate). */
function nextLevelValue(levels: readonly DrawingLevel[], tool: ToolId): number {
  const pool =
    tool === 'fib-time-zone' ? NEXT_ZONES : tool === 'gann-fan' ? NEXT_RAYS : NEXT_LEVELS;
  return pool.find((v) => !levels.some((l) => l.value === v)) ?? pool[0]!;
}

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
  const logScale = useWorkspace(
    (s) => s.charts.find((x) => x.id === s.activeChart)?.scale.mode === 'log',
  );
  // What Cancel puts back.
  const [original] = useState<Drawing | undefined>(() => (d ? structuredClone(d) : undefined));
  const [tab, setTab] = useState<Tab>('style');
  const ref = useRef<HTMLFormElement>(null);
  const uid = useId();
  const cancel = () => {
    if (chart && original) {
      chart.updateDrawing(id, {
        style: original.style,
        text: original.text,
        options: original.options,
        points: original.points,
        locked: original.locked ?? false,
        hidden: original.hidden ?? false,
      });
    }
    onClose();
  };
  useModal(ref, cancel);
  if (!chart || !d || !original) return null;
  // Edits apply live, so a stray click on the backdrop must not throw them away.
  const dirty =
    JSON.stringify([d.style, d.text, d.options, d.points, !!d.locked, !!d.hidden]) !==
    JSON.stringify([
      original.style,
      original.text,
      original.options,
      original.points,
      !!original.locked,
      !!original.hidden,
    ]);

  const caps = toolCapabilities(d.tool);
  const ext = effectiveExtension(d);
  const fillDefault = defaultFillOpacity(d.tool);
  const theme = themeUpDown();
  // What the main color paints: a one-color tool's ink, the border around a background, a line.
  const mainName = caps.singleColor ? 'Color' : caps.fillColor ? 'Border' : 'Line';
  const mainOpacity = caps.singleColor
    ? (d.options?.fillOpacity ?? fillDefault)
    : (d.style.opacity ?? 1);
  const title = TOOLS.find((t) => t.id === d.tool)?.label ?? 'Drawing';
  const opts: DrawingOptions = d.options ?? {};
  // Same fallbacks as chart-core's pricesOn / axisPricesOn (older drawings lack the fields).
  const pricesShown = opts.showPrices ?? opts.showLabels !== false;
  const axisPricesShown = opts.showAxisPrices ?? pricesShown;
  // Text opacity follows the line opacity until set on its own.
  const textOpacity = opts.textOpacity ?? d.style.opacity ?? 1;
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
    ['presets', 'Presets'],
    // A brush stroke's hundreds of sample points are not worth editing by hand.
    ...(caps.freehand ? [] : ([['coordinates', 'Coordinates']] as [Tab, string][])),
    ['visibility', 'Visibility'],
  ];

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40"
      onMouseDown={(e) => e.target === e.currentTarget && !dirty && cancel()}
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
        className="flex max-h-[85dvh] w-[min(30rem,94vw)] flex-col rounded-lg border border-border bg-surface shadow-menu"
      >
        <h2 className="px-5 pt-4 pb-1 text-base font-semibold">{title}</h2>
        <SettingsTabs label="Settings" idPrefix={uid} tabs={tabs} value={tab} onChange={setTab} />

        {/* Fixed height: the dialog keeps its size (and place) when switching tabs. */}
        <div
          role="tabpanel"
          id={panelId(uid)}
          aria-labelledby={tabId(uid, tab)}
          className="h-[min(24rem,60dvh)] overflow-y-auto px-5 py-4 text-sm"
        >
          {tab === 'style' && (
            <div className="grid gap-3">
              <Row label={mainName}>
                <ColorPicker
                  label={caps.singleColor ? 'Color' : `${mainName} color`}
                  value={mainColorOf(d, theme)}
                  onChange={(color) => patch(mainColorPatch(d, color))}
                />
                <input
                  type="range"
                  aria-label={caps.singleColor ? 'Opacity' : `${mainName} opacity`}
                  min={0}
                  max={100}
                  value={Math.round(mainOpacity * 100)}
                  onChange={(e) => {
                    const v = Number(e.target.value) / 100;
                    if (caps.singleColor) setOpt({ fillOpacity: v });
                    else setStyle({ opacity: v });
                  }}
                  className="w-28 accent-accent"
                />
                <span className="w-10 text-right text-xs text-fg-muted tabular-nums">
                  {Math.round(mainOpacity * 100)}%
                </span>
                {!caps.profile && (
                  <>
                    {caps.width && (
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
                    )}
                    {caps.dash && (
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
                    )}
                  </>
                )}
              </Row>
              {caps.fill && !caps.singleColor && (
                <Row label={caps.profile ? 'Bars' : caps.position ? 'Zones' : 'Background'}>
                  {caps.fillToggle && (
                    <Check
                      label="Show background"
                      checked={!!opts.showFill}
                      // The master switch: also resets every level's own background choice.
                      onChange={(showFill) =>
                        setOpt({
                          showFill,
                          ...(opts.levels && {
                            levels: opts.levels.map(({ fill: _fill, ...l }) => l),
                          }),
                        })
                      }
                    />
                  )}
                  {/* A disabled fieldset also takes the controls out of the Tab order. */}
                  <fieldset
                    disabled={!!caps.fillToggle && !opts.showFill}
                    className="m-0 inline-flex min-w-0 flex-wrap items-center gap-2 border-0 p-0 disabled:opacity-40"
                  >
                    {/* Fib bands take each level's own color (Levels tab). */}
                    {caps.fillColor && (
                      <ColorPicker
                        label={caps.profile ? 'Bar color' : 'Background color'}
                        value={backgroundOf(d, theme)}
                        onChange={(fillColor) => setOpt({ fillColor })}
                      />
                    )}
                    {caps.position && (
                      <>
                        <ColorPicker
                          label="Target color"
                          value={opts.targetColor ?? theme.up}
                          onChange={(targetColor) => setOpt({ targetColor })}
                        />
                        <ColorPicker
                          label="Stop color"
                          value={opts.stopColor ?? theme.down}
                          onChange={(stopColor) => setOpt({ stopColor })}
                        />
                      </>
                    )}
                    <input
                      type="range"
                      aria-label={
                        caps.profile
                          ? 'Value area opacity'
                          : caps.position
                            ? 'Zone opacity'
                            : 'Background opacity'
                      }
                      min={0}
                      max={100}
                      value={Math.round((opts.fillOpacity ?? fillDefault) * 100)}
                      onChange={(e) => setOpt({ fillOpacity: Number(e.target.value) / 100 })}
                      className="w-28 accent-accent"
                    />
                    <span className="w-10 text-right text-xs text-fg-muted tabular-nums">
                      {Math.round((opts.fillOpacity ?? fillDefault) * 100)}%
                    </span>
                  </fieldset>
                </Row>
              )}
              {caps.extend && (
                <Row label="Extend">
                  <Check
                    label="Left"
                    checked={ext.left}
                    onChange={(extendLeft) => setOpt({ extendLeft })}
                  />
                  <Check
                    label="Right"
                    checked={ext.right}
                    onChange={(extendRight) => setOpt({ extendRight })}
                  />
                </Row>
              )}
              {(caps.fibReverse || caps.trendLine) && (
                <Row label="Scale">
                  {caps.fibReverse && (
                    <Check
                      label="Reverse"
                      checked={!!opts.fibReverse}
                      onChange={(fibReverse) => setOpt({ fibReverse })}
                    />
                  )}
                  {caps.trendLine && (
                    <Check
                      label="Trend line"
                      checked={opts.showTrendLine !== false}
                      onChange={(showTrendLine) => setOpt({ showTrendLine })}
                    />
                  )}
                </Row>
              )}
              {caps.position && (
                <PositionSizeRows opts={opts} points={d.points} onChange={setOpt} />
              )}
              {caps.profile && (
                <>
                  <Row label="Rows">
                    <NumberField
                      label="Rows"
                      min={4}
                      max={200}
                      value={opts.profileRows ?? FRVP_DEFAULTS.rows}
                      onCommit={(v) => setOpt({ profileRows: Math.round(v) })}
                    />
                    <span className="text-xs text-fg-muted">value area</span>
                    <NumberField
                      label="Value area %"
                      min={10}
                      max={100}
                      value={opts.valueArea ?? FRVP_DEFAULTS.valueArea}
                      onCommit={(v) => setOpt({ valueArea: v })}
                    />
                    <span className="text-xs text-fg-muted">%</span>
                  </Row>
                  <Row label="Width">
                    <input
                      type="range"
                      aria-label="Profile width"
                      min={5}
                      max={100}
                      value={opts.profileWidth ?? FRVP_DEFAULTS.width}
                      onChange={(e) => setOpt({ profileWidth: Number(e.target.value) })}
                      className="w-28 accent-accent"
                    />
                    <span className="w-10 text-right text-xs text-fg-muted tabular-nums">
                      {opts.profileWidth ?? FRVP_DEFAULTS.width}%
                    </span>
                    <Segmented
                      label="Profile side"
                      value={opts.profileSide ?? 'left'}
                      options={[
                        ['left', 'Left'],
                        ['right', 'Right'],
                      ]}
                      onChange={(profileSide) => setOpt({ profileSide })}
                    />
                  </Row>
                  <Row label="POC">
                    <Check
                      label="Show"
                      checked={opts.showPoc !== false}
                      onChange={(showPoc) => setOpt({ showPoc })}
                    />
                    <fieldset
                      disabled={opts.showPoc === false}
                      className="m-0 inline-flex items-center gap-2 border-0 p-0 disabled:opacity-40"
                    >
                      <ColorPicker
                        label="POC color"
                        value={opts.pocColor ?? FRVP_DEFAULTS.pocColor}
                        onChange={(pocColor) => setOpt({ pocColor })}
                      />
                      <Check
                        label="Extend right"
                        checked={!!opts.extendRight}
                        onChange={(extendRight) => setOpt({ extendRight })}
                      />
                    </fieldset>
                  </Row>
                  <Row label="Value area">
                    <Check
                      label="Show VAH / VAL lines"
                      checked={opts.showValueArea !== false}
                      onChange={(showValueArea) => setOpt({ showValueArea })}
                    />
                  </Row>
                </>
              )}
              {(caps.labels || caps.prices || caps.axisPrices) && (
                <Row label="Labels">
                  {caps.labels && (
                    <Check
                      label="Show labels"
                      checked={opts.showLabels !== false}
                      onChange={(showLabels) => setOpt({ showLabels })}
                    />
                  )}
                  {caps.percentLevels && (
                    <Check
                      label="Levels as %"
                      checked={!!opts.levelsAsPercent}
                      onChange={(levelsAsPercent) => setOpt({ levelsAsPercent })}
                    />
                  )}
                  {caps.prices && (
                    <Check
                      label={caps.labels ? 'Prices on chart' : 'Price on chart'}
                      checked={pricesShown}
                      // Pin the scale setting first: older drawings let it follow this one.
                      onChange={(showPrices) =>
                        setOpt({ showPrices, showAxisPrices: axisPricesShown })
                      }
                    />
                  )}
                  {caps.axisPrices && (
                    <Check
                      label="Prices on scale"
                      checked={axisPricesShown}
                      onChange={(showAxisPrices) => setOpt({ showAxisPrices })}
                    />
                  )}
                </Row>
              )}
              <Row label="Lock">
                <Check
                  label="Prevent moving"
                  checked={!!d.locked}
                  onChange={(locked) => patch({ locked })}
                />
                <Check label="Hide" checked={!!d.hidden} onChange={(hidden) => patch({ hidden })} />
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
              <Row label="Text opacity">
                <input
                  type="range"
                  aria-label="Text opacity"
                  min={0}
                  max={100}
                  value={Math.round(textOpacity * 100)}
                  onChange={(e) => setOpt({ textOpacity: Number(e.target.value) / 100 })}
                  className="w-28 accent-accent"
                />
                <span className="w-10 text-right text-xs text-fg-muted tabular-nums">
                  {Math.round(textOpacity * 100)}%
                </span>
                {opts.textOpacity === undefined ? (
                  <span className="text-xs text-fg-muted">Follows line opacity</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => patch({ options: { ...opts, textOpacity: undefined } })}
                    className="rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-surface-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    Follow line opacity
                  </button>
                )}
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
                <div className="mb-2 grid gap-0.5">
                  <Check
                    label="Levels based on log scale"
                    checked={!!opts.logLevels}
                    onChange={(logLevels) => setOpt({ logLevels })}
                  />
                  <p className="pl-6 text-xs text-fg-muted">
                    {logScale
                      ? 'Splits the move by percentage, so levels stay evenly spaced on this log scale.'
                      : 'Splits the move by percentage. Meant for a logarithmic price scale; on a linear one the levels sit at uneven price steps.'}
                  </p>
                </div>
              )}
              {levels.length > 0 && (
                <div className={`${LEVEL_ROW} text-xs text-fg-muted`} aria-hidden>
                  <span>On</span>
                  <span>Ratio</span>
                  <span>Line</span>
                  <span>Fill</span>
                  <span />
                </div>
              )}
              {levels.map((l, i) => (
                <div key={i} className={LEVEL_ROW}>
                  <input
                    type="checkbox"
                    aria-label={`Show level ${l.value}`}
                    checked={l.enabled}
                    onChange={(e) =>
                      setLevels(
                        levels.map((x, k) => (k === i ? { ...x, enabled: e.target.checked } : x)),
                      )
                    }
                    className="size-4 accent-accent"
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
                    className={`${field} w-full min-w-0 font-mono ${l.enabled ? '' : 'text-fg-muted'}`}
                  />
                  <ColorPicker
                    label={`Level ${i + 1} color`}
                    value={l.color ?? d.style.color}
                    onChange={(color) =>
                      setLevels(levels.map((x, k) => (k === i ? { ...x, color } : x)))
                    }
                  />
                  {caps.fillToggle ? (
                    <input
                      type="checkbox"
                      aria-label={`Level ${l.value} background`}
                      title="Fill the band between this level and the next lower enabled level"
                      checked={l.fill ?? !!opts.showFill}
                      onChange={(e) =>
                        setLevels(
                          levels.map((x, k) => (k === i ? { ...x, fill: e.target.checked } : x)),
                        )
                      }
                      className="size-4 accent-accent"
                    />
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    aria-label={`Remove level ${l.value}`}
                    title="Remove level"
                    onClick={() => setLevels(levels.filter((_, k) => k !== i))}
                    className="grid size-8 place-items-center rounded-md text-fg-muted hover:bg-surface-raised hover:text-down"
                  >
                    <span aria-hidden>×</span>
                  </button>
                </div>
              ))}
              {levels.length === 0 && (
                <p className="text-xs text-fg-muted">
                  No levels. Add one, or reset to the defaults.
                </p>
              )}
              {caps.fillToggle && levels.length > 0 && (
                <p className="text-xs text-fg-muted">
                  A level&apos;s fill paints the band between it and the next lower level, in its
                  line color. Opacity is set on the Style tab.
                </p>
              )}
              <div className="mt-2 flex items-center gap-2">
                <Button
                  variant="outline"
                  disabled={levels.length >= MAX_LEVELS}
                  onClick={() =>
                    setLevels([...levels, { value: nextLevelValue(levels, d.tool), enabled: true }])
                  }
                >
                  Add level
                </Button>
                <Button variant="ghost" onClick={() => setOpt({ levels: undefined })}>
                  Reset to defaults
                </Button>
                <span className="ml-auto text-xs text-fg-muted tabular-nums">
                  {levels.length}/{MAX_LEVELS}
                </span>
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

          {tab === 'presets' && (
            <Presets
              tool={d.tool}
              current={presetOf({ style: d.style, options: opts, text: d.text })}
              onApply={(p) => patch(presetPatch(p))}
            />
          )}

          {tab === 'coordinates' && (
            <div className="grid gap-3">
              {d.points.map((p, i) => (
                <fieldset key={i} className="m-0 grid min-w-0 gap-1 border-0 p-0">
                  <legend className="mb-1 p-0 text-fg-muted">Point {i + 1}</legend>
                  <div
                    className={`grid grid-cols-1 gap-2 ${caps.timeOnly ? '' : 'min-[28rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]'}`}
                  >
                    {!caps.timeOnly && (
                      <label className="grid gap-0.5 text-xs text-fg-muted">
                        Price
                        <input
                          type="number"
                          step="any"
                          aria-label={`Point ${i + 1} price`}
                          value={Number(p.price.toPrecision(10))}
                          onChange={(e) => {
                            const price = e.target.valueAsNumber;
                            if (Number.isFinite(price))
                              patch({
                                points: d.points.map((q, k) => (k === i ? { ...q, price } : q)),
                              });
                          }}
                          className={`${field} w-full font-mono text-fg`}
                        />
                      </label>
                    )}
                    <label className="grid gap-0.5 text-xs text-fg-muted">
                      Time
                      <input
                        type="datetime-local"
                        aria-label={`Point ${i + 1} time`}
                        value={toLocalInput(p.time)}
                        onChange={(e) => {
                          const time = fromLocalInput(e.target.value);
                          if (Number.isFinite(time))
                            patch({
                              points: d.points.map((q, k) => (k === i ? { ...q, time } : q)),
                            });
                        }}
                        className={`${field} w-full text-fg`}
                      />
                    </label>
                  </div>
                </fieldset>
              ))}
              <p className="text-xs text-fg-muted">Times are in your local time zone · {ticker}</p>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
          <Button variant="outline" className="px-4" onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit" className="px-4">
            OK
          </Button>
        </div>
      </form>
    </div>
  );
}

/** Account size, risk and quantity of a long/short position, with the resulting size. */
function PositionSizeRows(props: {
  opts: DrawingOptions;
  points: Drawing['points'];
  onChange: (o: Partial<DrawingOptions>) => void;
}) {
  const { opts } = props;
  const [entry, target, stop] = props.points;
  const size =
    entry && target && stop ? positionSizing(entry.price, target.price, stop.price, opts) : null;
  return (
    <>
      <Row label="Account">
        <OptionalNumber
          label="Account size"
          value={opts.accountSize}
          placeholder="e.g. 10000"
          max={1e12}
          onCommit={(accountSize) => props.onChange({ accountSize })}
        />
        <OptionalNumber
          label="Risk %"
          value={opts.riskPercent}
          placeholder={String(DEFAULT_RISK_PERCENT)}
          max={100}
          onCommit={(riskPercent) => props.onChange({ riskPercent })}
          className="w-16"
        />
        <span className="text-xs text-fg-muted">% risk</span>
      </Row>
      <Row label="Quantity">
        <OptionalNumber
          label="Quantity"
          value={opts.quantity}
          placeholder="Auto"
          max={1e12}
          onCommit={(quantity) => props.onChange({ quantity })}
        />
        <span className="text-xs text-fg-muted" aria-live="polite">
          {size
            ? `${formatAmount(size.quantity, 4)} units · risk ${formatAmount(size.riskAmount)}`
            : 'Set an account size or quantity to show sizing on the chart.'}
        </span>
      </Row>
    </>
  );
}

/** Positive number input where an empty field means "not set" (and clears the option). */
function OptionalNumber(props: {
  label: string;
  value: number | undefined;
  placeholder?: string;
  max: number;
  onCommit: (v: number | undefined) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      inputMode="decimal"
      step="any"
      min={0}
      aria-label={props.label}
      placeholder={props.placeholder}
      value={draft ?? props.value ?? ''}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = e.target.valueAsNumber;
        if (e.target.value === '') props.onCommit(undefined);
        else if (Number.isFinite(v) && v > 0 && v <= props.max) props.onCommit(v);
      }}
      onBlur={() => setDraft(null)}
      className={`${field} ${props.className ?? 'w-28'}`}
    />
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
          className={`h-8 px-2.5 text-xs first:rounded-l-md last:rounded-r-md ${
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
    <div className="grid grid-cols-[5rem_1fr] items-center gap-2">
      <span className="text-fg-muted">{label}</span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/**
 * Number entry that lets you type through out-of-range values ("5" on the way to "55"): it
 * applies in-range numbers as they are typed and clamps (and re-shows the applied value) on blur.
 */
function NumberField(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (v: number) => Math.min(props.max, Math.max(props.min, v));
  return (
    <input
      type="number"
      aria-label={props.label}
      min={props.min}
      max={props.max}
      value={draft ?? props.value}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = e.target.valueAsNumber;
        if (Number.isFinite(v) && v >= props.min && v <= props.max) props.onCommit(v);
      }}
      onBlur={(e) => {
        const v = e.target.valueAsNumber;
        if (Number.isFinite(v)) props.onCommit(clamp(v));
        setDraft(null);
      }}
      className={`${field} w-20`}
    />
  );
}

function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 pr-1">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
        className="size-4 accent-accent"
      />
      {props.label}
    </label>
  );
}

/**
 * Saved customizations of this tool ("Fib A", "Fib B"…): save the drawing's style and
 * settings, apply one to it, and pick the one new drawings of the tool start with.
 */
function Presets(props: {
  tool: ToolId;
  current: Pick<ToolPreset, 'style' | 'options' | 'text'>;
  onApply: (p: ToolPreset) => void;
}) {
  const presets = useWorkspace((s) => s.toolPresets[props.tool]) ?? NO_PRESETS;
  const defaultId = useWorkspace((s) => s.toolDefaultPresets[props.tool]);
  const addToolPreset = useWorkspace((s) => s.addToolPreset);
  const deleteToolPreset = useWorkspace((s) => s.deleteToolPreset);
  const updateToolPreset = useWorkspace((s) => s.updateToolPreset);
  const setDefault = useWorkspace((s) => s.setDefaultToolPreset);
  const [name, setName] = useState('');
  const full = presets.length >= MAX_PRESETS_PER_TOOL;
  const save = () => {
    if (full) return;
    addToolPreset(props.tool, name || `Preset ${presets.length + 1}`, props.current);
    setName('');
  };
  return (
    <div className="grid gap-3">
      <p className="text-xs text-fg-muted">
        Save this drawing&apos;s style and settings (levels, colors, extension…) to reuse later. The
        starred preset is used for new drawings.
      </p>
      <div className="flex gap-2">
        <input
          aria-label="Preset name"
          placeholder="Preset name"
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              save();
            }
          }}
          className={`${field} min-w-0 flex-1`}
        />
        <Button variant="outline" disabled={full} onClick={save}>
          Save current
        </Button>
      </div>
      {full && (
        <p className="text-xs text-fg-muted">
          Preset limit reached ({MAX_PRESETS_PER_TOOL}). Delete one to save another.
        </p>
      )}
      {presets.length === 0 ? (
        <p className="text-xs text-fg-muted">No presets for this tool yet.</p>
      ) : (
        <ul className="grid gap-1.5" aria-label="Saved presets">
          {presets.map((p) => (
            <li key={p.id} className="flex items-center gap-2">
              <span
                className="size-3 shrink-0 rounded-full border border-border"
                style={{ background: p.style.color }}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <button
                type="button"
                aria-label={`Use ${p.name} for new drawings`}
                aria-pressed={defaultId === p.id}
                title={defaultId === p.id ? 'Default for new drawings' : 'Use for new drawings'}
                onClick={() => setDefault(props.tool, defaultId === p.id ? null : p.id)}
                className={`grid size-8 place-items-center rounded-md hover:bg-surface-raised ${defaultId === p.id ? 'text-accent' : 'text-fg-muted hover:text-fg'}`}
              >
                {defaultId === p.id ? <UiIcon name="star-filled" /> : <UiIcon name="star" />}
              </button>
              <Button variant="outline" className="px-2.5" onClick={() => props.onApply(p)}>
                Apply
              </Button>
              <Button
                variant="outline"
                className="px-2.5"
                aria-label={`Update ${p.name} with the current settings`}
                title="Overwrite this preset with the current settings"
                onClick={() => updateToolPreset(props.tool, p.id, props.current)}
              >
                Update
              </Button>
              <button
                type="button"
                aria-label={`Delete ${p.name}`}
                onClick={() => deleteToolPreset(props.tool, p.id)}
                title="Delete preset"
                className="grid size-8 place-items-center rounded-md text-fg-muted hover:bg-surface-raised hover:text-down"
              >
                <span aria-hidden>×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
