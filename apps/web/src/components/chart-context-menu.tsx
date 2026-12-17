'use client';

import { useEffect, useRef } from 'react';
import { useAccess } from '@/lib/access';
import {
  addHorizontalLine,
  cloneDrawing,
  moveDrawing,
  stepDrawingHistory,
} from '@/lib/drawing-actions';
import { useWorkspace } from '@/lib/store';
import { useToasts } from '@/lib/toasts';

export interface ContextMenuState {
  id: string | null;
  clientX: number;
  clientY: number;
  price: number | null;
  time: number | null;
}

/** Right-click menu: drawing actions on a drawing, chart actions elsewhere. */
export function ChartContextMenu({
  menu,
  onClose,
}: {
  menu: ContextMenuState;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const s = useWorkspace();
  const { can } = useAccess();
  const chart = s.chart;
  const d = menu.id ? s.drawings[s.ticker]?.find((x) => x.id === menu.id) : undefined;
  const price = menu.price === null ? null : Number(menu.price.toPrecision(8));

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    window.addEventListener('wheel', onClose, { passive: true });
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
      window.removeEventListener('wheel', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const item = (label: string, act: () => void, opts: { danger?: boolean; hint?: string } = {}) => (
    <button
      key={label}
      type="button"
      role="menuitem"
      onClick={() => {
        act();
        onClose();
      }}
      className={`flex w-full items-center justify-between gap-6 px-3 py-2 text-left text-sm hover:bg-surface-raised focus:bg-surface-raised focus:outline-none ${
        opts.danger ? 'text-down' : ''
      }`}
    >
      {label}
      {opts.hint && <span className="text-xs text-fg-muted">{opts.hint}</span>}
    </button>
  );
  const sep = (k: string) => <div key={k} className="my-1 h-px bg-border" role="separator" />;

  // Keep the menu on screen.
  const left = Math.min(menu.clientX, window.innerWidth - 230);
  const top = Math.min(menu.clientY, window.innerHeight - (d ? 300 : 200));

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={d ? 'Drawing actions' : 'Chart actions'}
      className="fixed z-50 w-56 rounded-lg border border-border bg-surface py-1 shadow-menu"
      style={{ left, top }}
    >
      {d && chart
        ? [
            item('Settings…', () => s.setDrawingSettings(d.id), { hint: 'Double-click' }),
            item(
              'Clone',
              () => cloneDrawing(s.selectedDrawings.length ? s.selectedDrawings : d.id),
              {
                hint: 'Ctrl+D',
              },
            ),
            sep('a'),
            item(d.locked ? 'Unlock' : 'Lock', () =>
              chart.updateDrawing(d.id, { locked: !d.locked }),
            ),
            item('Hide', () => chart.updateDrawing(d.id, { hidden: true })),
            item('Bring to front', () => moveDrawing(d.id, 'front')),
            item('Send to back', () => moveDrawing(d.id, 'back')),
            sep('b'),
            item(
              s.selectedDrawings.length > 1
                ? `Delete ${s.selectedDrawings.length} drawings`
                : 'Delete',
              () => chart.deleteSelectedDrawings(),
              { danger: true, hint: 'Del' },
            ),
          ]
        : [
            ...(price !== null && menu.time !== null
              ? [
                  ...(can('alerts')
                    ? [
                        item(`Add alert at ${price}`, () =>
                          s.setAlertDraft({ ticker: s.ticker, price }),
                        ),
                      ]
                    : []),
                  item(`Horizontal line at ${price}`, () => addHorizontalLine(price, menu.time!)),
                  item('Copy price', () => {
                    void navigator.clipboard
                      ?.writeText(String(price))
                      .then(() =>
                        useToasts
                          .getState()
                          .push({ title: 'Copied', body: String(price), tone: 'info' }),
                      );
                  }),
                  sep('c'),
                ]
              : []),
            item('Reset chart view', () => chart?.resetView(), { hint: 'Alt+R' }),
            item('Chart settings…', () => s.setSeriesSettingsOpen(true), {
              hint: 'Double-click a bar',
            }),
            item('Undo', () => stepDrawingHistory('undo'), { hint: 'Ctrl+Z' }),
            item('Redo', () => stepDrawingHistory('redo'), { hint: 'Ctrl+Y' }),
          ]}
    </div>
  );
}
