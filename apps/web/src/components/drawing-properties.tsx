'use client';

import { TOOLS, type DrawingStyle } from '@repo/chart-core';
import { lineFromDrawing } from '@/lib/drawing-alerts';
import { patchDrawings } from '@/lib/drawing-actions';
import { useWorkspace } from '@/lib/store';
import { ToolIcon } from './tool-icons';

export const DRAWING_COLORS = ['#2f8cf0', '#f0b429', '#e5484d', '#30a46c', '#a855f7', '#94a3b8'];

/** Floating bar for the selected drawing: color, width, dash, text, lock, delete. */
export function DrawingProperties() {
  const {
    chart,
    ticker,
    drawings,
    selectedDrawing,
    selectedDrawings,
    setDrawingStyle,
    setAlertDraft,
  } = useWorkspace();
  const many = selectedDrawings.length > 1;
  const d = selectedDrawing ? drawings[ticker]?.find((x) => x.id === selectedDrawing) : undefined;
  if (!chart || !d) return null;

  const setStyle = (patch: Partial<DrawingStyle>) => {
    const style = { ...d.style, ...patch };
    if (many) patchDrawings(selectedDrawings, (x) => ({ style: { ...x.style, ...patch } }));
    else chart.updateDrawing(d.id, { style });
    setDrawingStyle(style); // next drawings use the last style
  };

  const seg =
    'grid h-7 min-w-7 place-items-center rounded px-1 text-xs text-fg-muted hover:bg-surface-raised hover:text-fg';

  return (
    <div
      role="toolbar"
      aria-label="Drawing properties"
      // Bottom of the chart, clear of the legend; on phones it spans the chart and scrolls.
      className="absolute bottom-9 left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-lg border border-border bg-surface px-2 py-1 shadow-lg"
    >
      {many && (
        <span
          className="whitespace-nowrap px-1 text-xs text-fg-muted"
          data-testid="selection-count"
        >
          {selectedDrawings.length} selected
        </span>
      )}
      {DRAWING_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          aria-label={`Color ${c}`}
          aria-pressed={d.style.color === c}
          onClick={() => setStyle({ color: c })}
          className={`size-5 rounded-full border-2 ${d.style.color === c ? 'border-fg' : 'border-transparent'}`}
          style={{ background: c }}
        />
      ))}
      <span className="mx-1 h-5 w-px bg-border" aria-hidden />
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
      <span className="mx-1 h-5 w-px bg-border" aria-hidden />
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
              strokeDasharray={dash === 'dashed' ? '5 3' : dash === 'dotted' ? '2 2' : undefined}
            />
          </svg>
        </button>
      ))}
      {TOOLS.find((t) => t.id === d.tool)?.defaultText !== undefined && (
        <input
          aria-label="Text"
          placeholder="Text"
          value={d.text ?? ''}
          onChange={(e) => chart.updateDrawing(d.id, { text: e.target.value })}
          // A just-placed text drawing (still its default text): type right away.
          autoFocus={d.text === TOOLS.find((t) => t.id === d.tool)?.defaultText}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.currentTarget.blur();
              chart.selectDrawing(null);
            }
          }}
          className="ml-1 h-7 w-40 rounded border border-border bg-bg px-2 text-sm outline-none focus:border-accent"
        />
      )}
      {lineFromDrawing(d) && (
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
          className="inline-flex h-7 items-center rounded px-1.5 text-xs text-fg-muted hover:bg-surface-raised hover:text-fg"
          aria-label="Alert on this line"
          title="Alert when price crosses this line"
        >
          <ToolIcon tool="bell" />
          <span className="ml-1 hidden sm:inline">Alert</span>
        </button>
      )}
      {(d.tool === 'horizontal-line' || d.tool === 'horizontal-ray') && d.points[0] && (
        <button
          type="button"
          onClick={() =>
            setAlertDraft({ ticker, price: Number(d.points[0]!.price.toPrecision(8)) })
          }
          className="inline-flex h-7 items-center rounded px-1.5 text-xs text-fg-muted hover:bg-surface-raised hover:text-fg"
          aria-label="Alert at this price"
          title="Alert when price reaches this level"
        >
          <ToolIcon tool="bell" />
          <span className="ml-1 hidden sm:inline">Alert</span>
        </button>
      )}
      <span className="mx-1 h-5 w-px bg-border" aria-hidden />
      <button
        type="button"
        aria-pressed={!!d.locked}
        onClick={() =>
          many
            ? patchDrawings(selectedDrawings, () => ({ locked: !d.locked }))
            : chart.updateDrawing(d.id, { locked: !d.locked })
        }
        className={`${seg} ${d.locked ? 'text-accent' : ''}`}
      >
        {d.locked ? 'Locked' : 'Lock'}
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
