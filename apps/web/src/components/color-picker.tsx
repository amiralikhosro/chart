'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useWorkspace } from '@/lib/store';

export const DRAWING_COLORS = ['#2f8cf0', '#f0b429', '#e5484d', '#30a46c', '#a855f7', '#94a3b8'];

const isBuiltin = (c: string) => DRAWING_COLORS.includes(c.toLowerCase());
const HEX = /^#[0-9a-f]{6}$/i;
const GAP = 4;
const MARGIN = 8;

/**
 * One swatch button that opens a popover with the palette, the custom colors picked before
 * (saved per device, newest first) and a picker / hex field for any other color. A custom
 * color is saved once it stops changing, so dragging through the spectrum doesn't fill the
 * palette. The popover is `fixed` (never clipped by a scrolling dialog) and rendered in the
 * dialog around it or the body: inside a transformed parent (the draggable properties bar)
 * `fixed` would be relative to that parent and land off screen. It closes on Esc
 * (without closing the dialog around it), outside press, scroll or resize.
 */
export function ColorPicker(props: {
  label: string;
  value: string;
  onChange: (c: string) => void;
  /** Trigger size: `md` for the properties bar. */
  size?: 'sm' | 'md';
  /** The swatch is a ring for borders, next to a solid one for the background. */
  swatch?: 'fill' | 'border';
  /** Adds an opacity slider (0–1) to the popover. */
  opacity?: number;
  onOpacity?: (opacity: number) => void;
}) {
  const saved = useWorkspace((s) => s.savedColors);
  const addSavedColor = useWorkspace((s) => s.addSavedColor);
  const pending = useRef<{ color: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const flush = () => {
    if (!pending.current) return;
    clearTimeout(pending.current.timer);
    addSavedColor(pending.current.color);
    pending.current = null;
  };
  // Leaving (dialog closed, bar hidden) saves the last custom color picked.
  useEffect(() => flush, []);

  const custom = (color: string) => {
    props.onChange(color);
    if (pending.current) clearTimeout(pending.current.timer);
    if (isBuiltin(color)) {
      pending.current = null;
      return;
    }
    pending.current = { color, timer: setTimeout(flush, 600) };
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    flush();
    if (refocus) trigger.current?.focus({ preventScroll: true });
  };
  const pick = (c: string, fromSaved: boolean) => {
    props.onChange(c);
    if (fromSaved && !isBuiltin(c)) addSavedColor(c); // moves it to the front
    close(true);
  };

  // Place next to the trigger (flipping above when there is no room) and move focus in.
  useLayoutEffect(() => {
    const t = trigger.current;
    const p = pop.current;
    if (!open || !t || !p) return;
    const r = t.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = p;
    let top = r.bottom + GAP;
    if (top + h > innerHeight - MARGIN && r.top - GAP - h >= MARGIN) top = r.top - GAP - h;
    p.style.top = `${Math.max(MARGIN, Math.min(top, innerHeight - h - MARGIN))}px`;
    p.style.left = `${Math.max(MARGIN, Math.min(r.left, innerWidth - w - MARGIN))}px`;
    (
      p.querySelector<HTMLElement>('[aria-pressed="true"]') ??
      p.querySelector<HTMLElement>('button')
    )?.focus({ preventScroll: true });
  }, [open, saved.length]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      const n = e.target as Node;
      return !pop.current?.contains(n) && !trigger.current?.contains(n);
    };
    const onDown = (e: PointerEvent) => outside(e) && close(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close(true);
    };
    // Only a scroll that moves the trigger (an ancestor scrolled, or the page) detaches the
    // fixed popover from it; unrelated lists scrolling elsewhere must not close it.
    const onScroll = (e: Event) => {
      const n = e.target;
      const t = trigger.current;
      if (pop.current?.contains(n as Node)) return;
      if (n === document || (n instanceof Node && t && n.contains(t))) close(false);
    };
    const onAway = () => close(false);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onAway);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onAway);
    };
  }, [open]);

  const current = props.value.toLowerCase();
  const swatch = (c: string, fromSaved: boolean) => (
    <button
      key={c}
      type="button"
      aria-label={`${props.label} ${c}`}
      aria-pressed={current === c}
      title={fromSaved ? `Saved color ${c}` : c}
      onClick={() => pick(c, fromSaved)}
      className={`size-6 rounded-full border border-fg/25 pointer-coarse:size-8 ${
        current === c ? 'outline-2 outline-offset-2 outline-fg' : ''
      }`}
      style={{ background: c }}
    />
  );

  return (
    <span className="inline-flex shrink-0">
      <button
        ref={trigger}
        type="button"
        aria-label={props.label}
        aria-haspopup="true"
        aria-expanded={open}
        title={`${props.label} ${props.value}`}
        onClick={() => setOpen((o) => !o)}
        className={`grid place-items-center rounded-md border border-border hover:bg-surface-raised ${
          props.size === 'md' ? 'size-7 pointer-coarse:size-9' : 'h-8 w-9'
        } ${open ? 'bg-surface-raised' : ''}`}
      >
        <span
          className={`size-4 rounded-sm ${props.swatch === 'border' ? 'border-[3px]' : 'border border-fg/25'}`}
          style={
            props.swatch === 'border' ? { borderColor: props.value } : { background: props.value }
          }
          aria-hidden
        />
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            role="group"
            aria-label={props.label}
            data-esc-layer
            // Leaving by Tab closes it; a null target (native color dialog) does not.
            onBlur={(e) => {
              const to = e.relatedTarget as Node | null;
              if (to && !pop.current?.contains(to) && !trigger.current?.contains(to)) close(false);
            }}
            className="fixed z-[60] grid w-56 grid-cols-[minmax(0,1fr)] gap-2 rounded-md border border-border bg-surface-raised p-2 shadow-menu"
            style={{ top: 0, left: 0 }}
          >
            <div className="flex flex-wrap gap-1.5">
              {DRAWING_COLORS.map((c) => swatch(c, false))}
            </div>
            {saved.length > 0 && (
              <div className="grid gap-1 border-t border-border pt-2">
                <span className="text-xs text-fg-muted">Saved</span>
                <div className="flex flex-wrap gap-1.5">{saved.map((c) => swatch(c, true))}</div>
              </div>
            )}
            <div className="flex items-center gap-2 border-t border-border pt-2">
              <input
                type="color"
                aria-label={`${props.label} (custom)`}
                value={HEX.test(props.value) ? props.value : '#2f8cf0'}
                onChange={(e) => custom(e.target.value)}
                className="h-8 w-9 shrink-0 cursor-pointer rounded-md border border-border bg-transparent p-0.5"
              />
              <HexField label={props.label} value={props.value} onCommit={custom} />
            </div>
            {props.onOpacity && (
              <label className="flex items-center gap-2 border-t border-border pt-2 text-xs text-fg-muted">
                Opacity
                <input
                  type="range"
                  aria-label={`${props.label} opacity`}
                  min={0}
                  max={100}
                  value={Math.round((props.opacity ?? 1) * 100)}
                  onChange={(e) => props.onOpacity!(Number(e.target.value) / 100)}
                  className="min-w-0 flex-1 accent-accent"
                />
                <span className="w-8 text-right tabular-nums">
                  {Math.round((props.opacity ?? 1) * 100)}%
                </span>
              </label>
            )}
          </div>,
          trigger.current?.closest('[role="dialog"]') ?? document.body,
        )}
    </span>
  );
}

/** `#rrggbb` text entry: applies as soon as it is a complete color, resets on blur if not. */
function HexField(props: { label: string; value: string; onCommit: (c: string) => void }) {
  const [draft, setDraft] = useState(props.value);
  const [seen, setSeen] = useState(props.value);
  if (seen !== props.value) {
    setSeen(props.value);
    setDraft(props.value);
  }
  const norm = (v: string) => (v.startsWith('#') ? v : `#${v}`).toLowerCase();
  return (
    <input
      aria-label={`${props.label} hex`}
      value={draft}
      maxLength={7}
      spellCheck={false}
      onChange={(e) => {
        setDraft(e.target.value);
        if (HEX.test(norm(e.target.value))) props.onCommit(norm(e.target.value));
      }}
      onBlur={() => setDraft(props.value)}
      // Enter confirms the field; it must not submit the dialog around the picker.
      onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
      className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg px-2 font-mono text-sm outline-none focus:border-accent"
    />
  );
}
