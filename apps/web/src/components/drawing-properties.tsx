'use client';

import { useEffect, useRef, useState } from 'react';
import {
  TOOLS,
  backgroundOf,
  defaultFillOpacity,
  mainColorOf,
  mainColorPatch,
  toolCapabilities,
  type Drawing,
  type DrawingOptions,
  type DrawingStyle,
  type ToolId,
} from '@repo/chart-core';
import { useAccess } from '@/lib/access';
import { themeUpDown } from '@/lib/css-color';
import { lineFromDrawing } from '@/lib/drawing-alerts';
import { patchDrawings } from '@/lib/drawing-actions';
import { startFloatDrag } from '@/lib/drag-float';
import {
  MAX_PRESETS_PER_TOOL,
  presetOf,
  presetPatch,
  type ToolPreset,
  uniquePresetName,
} from '@/lib/drawing-presets';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspace } from '@/lib/store';
import { ColorPicker } from './color-picker';
import { ToolIcon } from './tool-icons';

const NO_PRESETS: ToolPreset[] = [];

const seg =
  'grid h-8 min-w-8 place-items-center rounded-md px-1.5 text-xs text-fg-muted transition-colors hover:bg-surface-raised hover:text-fg pointer-coarse:h-9 pointer-coarse:min-w-9';
const group = 'flex items-center gap-0.5 rounded-md bg-bg/80 p-0.5';

/** Floating bar for the selected drawing: templates, style, lock, delete — drag to move. */
export function DrawingProperties() {
  const { can } = useAccess();
  const {
    chart,
    ticker,
    drawings,
    selectedDrawing,
    selectedDrawings,
    setDrawingStyle,
    setAlertDraft,
    propertiesBarOffset,
    setPropertiesBarOffset,
  } = useWorkspace(
    useShallow((s) => ({
      chart: s.chart,
      ticker: s.ticker,
      drawings: s.drawings,
      selectedDrawing: s.selectedDrawing,
      selectedDrawings: s.selectedDrawings,
      setDrawingStyle: s.setDrawingStyle,
      setAlertDraft: s.setAlertDraft,
      propertiesBarOffset: s.propertiesBarOffset,
      setPropertiesBarOffset: s.setPropertiesBarOffset,
    })),
  );
  const many = selectedDrawings.length > 1;
  const d = selectedDrawing ? drawings[ticker]?.find((x) => x.id === selectedDrawing) : undefined;
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTemplatesOpen(false);
  }, [selectedDrawing]);

  useEffect(() => {
    if (!templatesOpen) return;
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setTemplatesOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setTemplatesOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [templatesOpen]);

  if (!chart || !d) return null;

  const setStyle = (patch: Partial<DrawingStyle>) => {
    const style = { ...d.style, ...patch };
    if (many) patchDrawings(selectedDrawings, (x) => ({ style: { ...x.style, ...patch } }));
    else chart.updateDrawing(d.id, { style });
    setDrawingStyle(style);
  };
  const caps = toolCapabilities(d.tool);
  const theme = themeUpDown();
  const patchAll = (patch: (x: Drawing) => Partial<Drawing>) => {
    if (many) patchDrawings(selectedDrawings, patch);
    else chart.updateDrawing(d.id, patch(d));
  };
  const setColor = (color: string) => {
    patchAll((x) => mainColorPatch(x, color));
    setDrawingStyle({ ...d.style, color });
  };
  // Only drawings that have the setting: a selection can mix tools.
  const setOption = (has: (tool: ToolId) => boolean, o: Partial<DrawingOptions>) =>
    patchAll((x) => (has(x.tool) ? { options: { ...x.options, ...o } } : {}));
  const hasBackground = (tool: ToolId) =>
    toolCapabilities(tool).fillColor && !toolCapabilities(tool).singleColor;
  const isPosition = (tool: ToolId) => toolCapabilities(tool).position;
  const fillOpacity = d.options?.fillOpacity ?? defaultFillOpacity(d.tool);
  // One-color tools are painted with their fill, so that is the opacity that shows.
  const opacity = caps.singleColor ? fillOpacity : (d.style.opacity ?? 1);
  const setOpacity = (v: number) =>
    caps.singleColor
      ? setOption((tool) => toolCapabilities(tool).singleColor, { fillOpacity: v })
      : setStyle({ opacity: v });

  return (
    <div
      ref={root}
      role="toolbar"
      aria-label="Drawing properties"
      data-testid="drawing-properties"
      style={{ transform: `translate(${propertiesBarOffset.x}px, ${propertiesBarOffset.y}px)` }}
      className="absolute inset-x-2 bottom-9 z-20 mx-auto flex w-fit max-w-[calc(100%-1rem)] flex-wrap items-center justify-center gap-x-1.5 gap-y-1 rounded-xl border border-border bg-surface/95 px-1.5 py-1 shadow-lg backdrop-blur-sm"
    >
      <button
        type="button"
        aria-label="Move properties bar"
        title="Drag to move"
        onPointerDown={(e) =>
          startFloatDrag(
            e.nativeEvent,
            e.currentTarget,
            propertiesBarOffset,
            setPropertiesBarOffset,
          )
        }
        className="grid h-8 w-6 cursor-grab place-items-center rounded-md text-fg-muted active:cursor-grabbing hover:bg-surface-raised hover:text-fg pointer-coarse:h-9"
      >
        <ToolIcon tool="grip" />
      </button>

      <div className="relative">
        <button
          type="button"
          aria-label="Templates"
          aria-expanded={templatesOpen}
          title="Saved templates for this tool"
          data-testid="drawing-templates"
          onClick={() => setTemplatesOpen((o) => !o)}
          className={`${seg} ${templatesOpen ? 'bg-surface-raised text-fg' : ''}`}
        >
          <ToolIcon tool="templates" />
        </button>
        {templatesOpen && (
          <TemplatesMenu
            tool={d.tool}
            style={d.style}
            options={d.options ?? {}}
            text={d.text}
            onApply={(p) => {
              if (many) {
                patchDrawings(
                  selectedDrawings.filter((id) =>
                    drawings[ticker]?.some((x) => x.id === id && x.tool === d.tool),
                  ),
                  () => presetPatch(p),
                );
              } else {
                chart.updateDrawing(d.id, presetPatch(p));
                setDrawingStyle(p.style);
              }
              setTemplatesOpen(false);
            }}
            onClose={() => setTemplatesOpen(false)}
          />
        )}
      </div>

      <span className="mx-0.5 h-5 w-px bg-border" aria-hidden />

      {many && (
        <span
          className="whitespace-nowrap px-1 text-xs text-fg-muted"
          data-testid="selection-count"
        >
          {selectedDrawings.length} selected
        </span>
      )}
      <ColorPicker
        label={hasBackground(d.tool) ? 'Border color' : 'Color'}
        size="md"
        swatch={hasBackground(d.tool) ? 'border' : 'fill'}
        value={mainColorOf(d, theme)}
        onChange={setColor}
      />
      {hasBackground(d.tool) && (
        <ColorPicker
          label="Background color"
          size="md"
          value={backgroundOf(d, theme)}
          onChange={(fillColor) => setOption(hasBackground, { fillColor })}
          opacity={fillOpacity}
          onOpacity={(v) => setOption(hasBackground, { fillOpacity: v })}
        />
      )}
      {isPosition(d.tool) && (
        <>
          <ColorPicker
            label="Target color"
            size="md"
            value={d.options?.targetColor ?? theme.up}
            onChange={(targetColor) => setOption(isPosition, { targetColor })}
            opacity={fillOpacity}
            onOpacity={(v) => setOption(isPosition, { fillOpacity: v })}
          />
          <ColorPicker
            label="Stop color"
            size="md"
            value={d.options?.stopColor ?? theme.down}
            onChange={(stopColor) => setOption(isPosition, { stopColor })}
            opacity={fillOpacity}
            onOpacity={(v) => setOption(isPosition, { fillOpacity: v })}
          />
        </>
      )}
      <label className="flex items-center gap-1 px-0.5" title="Line opacity">
        <input
          type="range"
          aria-label="Line opacity"
          min={0}
          max={100}
          value={Math.round(opacity * 100)}
          onChange={(e) => setOpacity(Number(e.target.value) / 100)}
          className="w-16 accent-accent pointer-coarse:w-20"
        />
        <span className="w-8 text-right text-2xs text-fg-muted tabular-nums">
          {Math.round(opacity * 100)}%
        </span>
      </label>
      {caps.width && (
        <div role="group" aria-label="Line width" className={group}>
          {([1, 2, 3, 4] as const).map((w) => (
            <button
              key={w}
              type="button"
              aria-label={`Width ${w}`}
              aria-pressed={d.style.width === w}
              onClick={() => setStyle({ width: w })}
              className={`${seg} ${d.style.width === w ? 'bg-surface-raised text-fg' : ''}`}
            >
              <span className="block w-4 rounded bg-current" style={{ height: w }} />
            </button>
          ))}
        </div>
      )}
      {caps.dash && (
        <div role="group" aria-label="Line style" className={group}>
          {(['solid', 'dashed', 'dotted'] as const).map((dash) => (
            <button
              key={dash}
              type="button"
              aria-label={`${dash} line`}
              aria-pressed={d.style.dash === dash}
              onClick={() => setStyle({ dash })}
              className={`${seg} ${d.style.dash === dash ? 'bg-surface-raised text-fg' : ''}`}
            >
              <svg width="18" height="4" aria-hidden>
                <line
                  x1="0"
                  y1="2"
                  x2="18"
                  y2="2"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeDasharray={
                    dash === 'dashed' ? '5 3' : dash === 'dotted' ? '2 2' : undefined
                  }
                />
              </svg>
            </button>
          ))}
        </div>
      )}
      {TOOLS.find((t) => t.id === d.tool)?.defaultText !== undefined && (
        <input
          aria-label="Text"
          placeholder="Text"
          value={d.text ?? ''}
          maxLength={500}
          onChange={(e) => chart.updateDrawing(d.id, { text: e.target.value })}
          autoFocus={d.text === TOOLS.find((t) => t.id === d.tool)?.defaultText}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.currentTarget.blur();
              chart.selectDrawing(null);
            }
          }}
          className="h-8 w-40 min-w-24 max-w-full rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent pointer-coarse:h-9"
        />
      )}

      <span className="mx-0.5 h-5 w-px bg-border" aria-hidden />

      {can('alerts') && lineFromDrawing(d) && (
        <button
          type="button"
          onClick={() =>
            setAlertDraft({
              ticker,
              line: {
                line: lineFromDrawing(d)!,
                drawingId: d.id,
                label: TOOLS.find((t) => t.id === d.tool)?.label ?? 'Line',
              },
            })
          }
          className={`${seg} gap-1 px-2`}
          aria-label="Alert on this line"
          title="Alert when price crosses this line"
        >
          <ToolIcon tool="bell" />
        </button>
      )}
      {can('alerts') &&
        (d.tool === 'horizontal-line' || d.tool === 'horizontal-ray') &&
        d.points[0] && (
          <button
            type="button"
            onClick={() =>
              setAlertDraft({ ticker, price: Number(d.points[0]!.price.toPrecision(8)) })
            }
            className={`${seg} gap-1 px-2`}
            aria-label="Alert at this price"
            title="Alert when price reaches this level"
          >
            <ToolIcon tool="bell" />
          </button>
        )}
      <button
        type="button"
        aria-label={d.hidden ? 'Show drawing' : 'Hide drawing'}
        title={d.hidden ? 'Hidden: click to show' : 'Hide (keeps it in the Objects panel)'}
        aria-pressed={!!d.hidden}
        onClick={() =>
          many
            ? patchDrawings(selectedDrawings, () => ({ hidden: !d.hidden }))
            : chart.updateDrawing(d.id, { hidden: !d.hidden })
        }
        className={`${seg} ${d.hidden ? 'text-accent' : ''}`}
      >
        <ToolIcon tool={d.hidden ? 'eye-off' : 'eye'} />
      </button>
      <button
        type="button"
        aria-label="Lock drawing"
        title={d.locked ? 'Locked: click to allow moving' : 'Lock (prevent moving)'}
        aria-pressed={!!d.locked}
        onClick={() =>
          many
            ? patchDrawings(selectedDrawings, () => ({ locked: !d.locked }))
            : chart.updateDrawing(d.id, { locked: !d.locked })
        }
        className={`${seg} ${d.locked ? 'text-accent' : ''}`}
      >
        <ToolIcon tool="lock" />
      </button>
      <button
        type="button"
        aria-label="Drawing settings"
        title="Settings (or double-click the drawing)"
        onClick={() => useWorkspace.getState().setDrawingSettings(d.id)}
        className={seg}
      >
        <ToolIcon tool="settings" />
      </button>
      <button
        type="button"
        aria-label={many ? 'Delete selected drawings' : 'Delete drawing'}
        title="Delete (Del)"
        onClick={() => chart.deleteSelectedDrawings()}
        className={`${seg} hover:text-down`}
      >
        <ToolIcon tool="trash" />
      </button>
    </div>
  );
}

function TemplatesMenu(props: {
  tool: ToolId;
  style: DrawingStyle;
  options: ToolPreset['options'];
  text: string | undefined;
  onApply: (p: ToolPreset) => void;
  onClose: () => void;
}) {
  const presets = useWorkspace((s) => s.toolPresets[props.tool]) ?? NO_PRESETS;
  const defaultId = useWorkspace((s) => s.toolDefaultPresets[props.tool]);
  const addToolPreset = useWorkspace((s) => s.addToolPreset);
  const setDefault = useWorkspace((s) => s.setDefaultToolPreset);
  const setDrawingSettings = useWorkspace((s) => s.setDrawingSettings);
  const selectedDrawing = useWorkspace((s) => s.selectedDrawing);
  const label = TOOLS.find((t) => t.id === props.tool)?.label ?? 'tool';
  const full = presets.length >= MAX_PRESETS_PER_TOOL;

  const save = () => {
    if (full) return;
    addToolPreset(
      props.tool,
      uniquePresetName(presets, label),
      presetOf({ style: props.style, options: props.options, text: props.text }),
    );
  };

  return (
    <div
      role="menu"
      aria-label={`${label} templates`}
      data-testid="drawing-templates-menu"
      className="absolute bottom-[calc(100%+0.5rem)] left-0 z-40 w-64 overflow-hidden rounded-lg border border-border bg-surface shadow-menu"
    >
      <div className="border-b border-border px-3 py-2">
        <p className="text-xs font-medium text-fg">Templates</p>
        <p className="text-xs text-fg-muted">Saved styles for {label}</p>
      </div>
      {presets.length === 0 ? (
        <div className="grid gap-2 px-3 py-3">
          <p className="text-xs text-fg-muted">
            No templates yet. Save this drawing&apos;s style to reuse it later.
          </p>
          <button
            type="button"
            role="menuitem"
            disabled={full}
            onClick={save}
            className="rounded-md bg-accent px-2.5 py-1.5 text-left text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50"
          >
            Save current as template
          </button>
        </div>
      ) : (
        <ul className="max-h-56 overflow-y-auto py-1">
          {presets.map((p) => (
            <li key={p.id} className="flex items-center hover:bg-surface-raised">
              <button
                type="button"
                role="menuitem"
                title={`Apply “${p.name}”`}
                onClick={() => props.onApply(p)}
                className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-sm"
              >
                <span
                  className="size-2.5 shrink-0 rounded-full border border-border"
                  style={{ background: p.style.color }}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
              </button>
              <button
                type="button"
                aria-label={`Use ${p.name} for new drawings`}
                aria-pressed={defaultId === p.id}
                title={defaultId === p.id ? 'Default for new drawings' : 'Use for new drawings'}
                onClick={() => setDefault(props.tool, defaultId === p.id ? null : p.id)}
                className={`mr-1.5 grid size-7 shrink-0 place-items-center rounded-md hover:bg-bg ${defaultId === p.id ? 'text-accent' : 'text-fg-muted'}`}
              >
                <ToolIcon tool="star" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-1 border-t border-border p-1.5">
        {presets.length > 0 && (
          <button
            type="button"
            role="menuitem"
            disabled={full}
            onClick={save}
            className="flex-1 rounded-md px-2 py-1.5 text-xs text-fg-muted hover:bg-surface-raised hover:text-fg disabled:opacity-50"
          >
            Save current
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            if (selectedDrawing) setDrawingSettings(selectedDrawing);
            props.onClose();
          }}
          className="flex-1 rounded-md px-2 py-1.5 text-xs text-fg-muted hover:bg-surface-raised hover:text-fg"
        >
          Manage in settings
        </button>
      </div>
    </div>
  );
}
