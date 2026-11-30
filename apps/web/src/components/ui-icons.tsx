/**
 * Small line icons for UI chrome (menus, rows, buttons): one stroke weight and grid so
 * chevrons, close marks and actions look the same everywhere instead of mixing Unicode
 * glyphs whose size and weight depend on the font. Drawing-tool icons are `ToolIcon`.
 */
export type UiIconName =
  | 'chevron-down'
  | 'chevron-right'
  | 'close'
  | 'edit'
  | 'import'
  | 'export'
  | 'plus'
  | 'check'
  | 'play'
  | 'pause'
  | 'step-back'
  | 'step-forward'
  | 'flip'
  | 'star'
  | 'star-filled'
  | 'warning';

const PATHS: Record<UiIconName, string> = {
  'chevron-down': 'M4 6l4 4 4-4',
  'chevron-right': 'M6 4l4 4-4 4',
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  edit: 'M10.5 3.5l2 2L6 12H4v-2zM9.5 4.5l2 2',
  import: 'M8 2.5v7M5 6.5l3 3 3-3M3 11.5v2h10v-2',
  export: 'M8 9.5v-7M5 5.5l3-3 3 3M3 11.5v2h10v-2',
  plus: 'M8 3v10M3 8h10',
  check: 'M3.5 8.5l3 3 6-7',
  play: 'M5 3.5v9l7-4.5z',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  'step-back': 'M12 3.5v9L6 8zM4 3.5v9',
  'step-forward': 'M4 3.5v9L10 8zM12 3.5v9',
  flip: 'M5 2.5v11M2.5 5L5 2.5 7.5 5M11 13.5v-11M8.5 11l2.5 2.5 2.5-2.5',
  star: 'M8 2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.2 4.4 13.1l.7-4L2.2 6.3l4-.6z',
  'star-filled': 'M8 2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.2 4.4 13.1l.7-4L2.2 6.3l4-.6z',
  warning: 'M8 2.5l6 10.5H2zM8 7v2.5M8 11.3v.2',
};

const FILLED = new Set<UiIconName>(['play', 'star-filled', 'step-back', 'step-forward']);

export function UiIcon({
  name,
  size = 16,
  className = '',
}: {
  name: UiIconName;
  size?: number;
  className?: string;
}) {
  const filled = FILLED.has(name);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
      focusable="false"
      className={`shrink-0 ${className}`}
    >
      <path
        d={PATHS[name]}
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
