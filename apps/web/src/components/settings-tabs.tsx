'use client';

import { useRef } from 'react';

/** `id` of a tab button and of the panel it controls, for `aria-labelledby` / `aria-controls`. */
export const tabId = (prefix: string, tab: string) => `${prefix}-tab-${tab}`;
export const panelId = (prefix: string) => `${prefix}-panel`;

/**
 * Tab strip for the settings dialogs: roving tabindex with Arrow/Home/End keys, one line
 * that scrolls sideways instead of wrapping or clipping when the dialog is narrow, and the
 * active tab's underline sitting on the strip's bottom border.
 */
export function SettingsTabs<T extends string>(props: {
  label: string;
  /** Prefix for the ids (use `useId()` of the dialog). */
  idPrefix: string;
  tabs: readonly (readonly [T, string])[];
  value: T;
  onChange: (t: T) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = props.tabs.findIndex(([t]) => t === props.value);
    const last = props.tabs.length - 1;
    const next =
      e.key === 'ArrowRight'
        ? (i + 1) % props.tabs.length
        : e.key === 'ArrowLeft'
          ? (i - 1 + props.tabs.length) % props.tabs.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : -1;
    if (next < 0) return;
    e.preventDefault();
    const [t] = props.tabs[next]!;
    props.onChange(t);
    list.current?.querySelector<HTMLElement>(`[data-tab="${t}"]`)?.focus();
  };
  return (
    <div
      ref={list}
      role="tablist"
      aria-label={props.label}
      onKeyDown={onKeyDown}
      // The strip's bottom rule is an inset shadow (not a border) so the active underline sits on
      // it without the tabs overflowing the strip by a pixel (that made a vertical scrollbar).
      className="flex gap-1 overflow-x-auto overflow-y-hidden px-4 pt-2 shadow-[inset_0_-1px_0_0_var(--color-border)]"
    >
      {props.tabs.map(([t, text]) => {
        const on = props.value === t;
        return (
          <button
            key={t}
            id={tabId(props.idPrefix, t)}
            data-tab={t}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={panelId(props.idPrefix)}
            tabIndex={on ? 0 : -1}
            onClick={() => props.onChange(t)}
            className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm outline-offset-[-2px] ${
              on ? 'border-accent text-fg' : 'border-transparent text-fg-muted hover:text-fg'
            }`}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}
