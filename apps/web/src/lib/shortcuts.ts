import type { ToolId } from '@repo/chart-core';

/** Alt+key drawing shortcuts (shown in tool tooltips). */
export const SHORTCUTS: Record<string, ToolId> = {
  KeyT: 'trend-line',
  KeyH: 'horizontal-line',
  KeyJ: 'horizontal-ray',
  KeyV: 'vertical-line',
  KeyC: 'cross-line',
  KeyF: 'fib-retracement',
  KeyR: 'rectangle',
  KeyP: 'parallel-channel',
  KeyL: 'long-position',
  KeyS: 'short-position',
};

/** "Alt+T" for a tool with a shortcut (⌥ on macOS). */
export function shortcutOf(tool: ToolId): string | null {
  const code = Object.entries(SHORTCUTS).find(([, t]) => t === tool)?.[0];
  if (!code) return null;
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return `${mac ? '⌥' : 'Alt+'}${code.replace('Key', '')}`;
}
