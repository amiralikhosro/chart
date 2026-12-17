'use client';

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { filterOptions, type SearchOption } from '@/lib/search-options';
import { UiIcon } from './ui-icons';

export interface SelectOption extends SearchOption {
  /** Right-aligned content (price, count). */
  trailing?: ReactNode;
}

const EDGE = 8;

/**
 * A select box with a search field: a button showing the current choice opens a filterable
 * list. Arrows move, Enter picks, Escape closes; focus returns to the button.
 */
export function SearchSelect({
  label,
  value,
  options,
  onChange,
  placeholder,
  loading = false,
  width = 304,
  className = '',
  onOpenChange,
  children,
}: {
  /** Names the button, the search field and the list. */
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder: string;
  loading?: boolean;
  width?: number;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  /** The button's content: the current choice. */
  children: ReactNode;
}) {
  const [open, setOpenState] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [at, setAt] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const shown = filterOptions(options, q);

  const setOpen = (next: boolean) => {
    if (next) {
      setQ('');
      setActive(
        Math.max(
          0,
          options.findIndex((o) => o.value === value),
        ),
      );
    }
    setOpenState(next);
    onOpenChange?.(next);
  };
  const close = useRef(() => {});
  close.current = () => setOpen(false);

  useLayoutEffect(() => {
    if (!open) return;
    // Fixed: the toolbar scrolls sideways on phones and dialogs clip their content.
    const place = () => {
      const b = button.current?.getBoundingClientRect();
      if (!b) return;
      const w = Math.min(width, window.innerWidth - 2 * EDGE);
      const left = Math.max(EDGE, Math.min(b.left, window.innerWidth - EDGE - w));
      const top = b.bottom + 4;
      setAt({ left, top, maxHeight: Math.max(160, window.innerHeight - top - EDGE) });
    };
    place();
    const outside = (e: MouseEvent) => !root.current?.contains(e.target as Node) && close.current();
    window.addEventListener('resize', place);
    window.addEventListener('mousedown', outside);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('mousedown', outside);
    };
  }, [open, width]);

  useEffect(() => {
    if (open) list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [open, active, at]);

  const pick = (o: SelectOption | undefined) => {
    if (!o) return;
    setOpen(false);
    button.current?.focus();
    if (o.value !== value) onChange(o.value);
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) setActive((i) => Math.max(0, Math.min(shown.length - 1, i + move)));
    else if (e.key === 'Enter') pick(shown[active]);
    else if (e.key === 'Escape') {
      setOpen(false);
      button.current?.focus();
    } else {
      if (e.key === 'Tab') setOpen(false);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div ref={root} className={`relative shrink-0 ${className}`}>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
          e.preventDefault();
          setOpen(true);
        }}
        className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 text-sm font-medium text-fg hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
      >
        {children}
        <UiIcon name="chevron-down" size={12} className="text-fg-muted" />
      </button>
      {open && at && (
        <div
          data-esc-layer
          style={{ ...at, width: Math.min(width, window.innerWidth - 2 * EDGE) }}
          className="fixed z-50 flex flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-menu"
        >
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-label={placeholder}
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
            value={q}
            placeholder={placeholder}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            className="shrink-0 border-b border-border bg-transparent px-3 py-2 text-sm outline-none placeholder:text-fg-muted"
          />
          <ul
            ref={list}
            id={`${id}-list`}
            role="listbox"
            aria-label={label}
            className="max-h-96 min-h-0 overflow-y-auto py-1"
          >
            {shown.map((o, i) => {
              const selected = o.value === value;
              return (
                <li key={o.value} role="presentation">
                  {o.group && o.group !== shown[i - 1]?.group && (
                    <p className="px-3 pb-1 pt-2 text-xs font-medium text-fg-muted">{o.group}</p>
                  )}
                  <div
                    id={`${id}-${i}`}
                    role="option"
                    aria-selected={selected}
                    data-active={i === active ? '' : undefined}
                    onMouseMove={() => i !== active && setActive(i)}
                    // Keep focus in the search field until the choice is made.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(o)}
                    className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm ${
                      i === active ? 'bg-surface-raised' : ''
                    }`}
                  >
                    <span className="w-4 shrink-0 text-accent" aria-hidden>
                      {selected && <UiIcon name="check" />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-medium">{o.label}</span>
                      {o.detail && <span className="ml-2 text-xs text-fg-muted">{o.detail}</span>}
                    </span>
                    {o.trailing}
                  </div>
                </li>
              );
            })}
          </ul>
          {shown.length === 0 && (
            <p role="status" className="px-3 pb-3 pt-1 text-sm text-fg-muted">
              {loading ? 'Loading…' : `Nothing matches “${q}”`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
