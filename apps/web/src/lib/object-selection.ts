/**
 * Desktop-style list selection for the Objects panel. `order` is the visible row order.
 * - plain click: just that row (it becomes the range anchor)
 * - Ctrl/⌘-click: add or remove that row (it becomes the anchor)
 * - Shift-click: every row from the anchor to the clicked row, both included
 *   (Ctrl/⌘+Shift adds that range to the current selection)
 * The first id of the result is the clicked row (the chart's primary selection).
 */
export function nextSelection(
  order: readonly string[],
  current: readonly string[],
  anchor: string | null,
  clicked: string,
  mods: { shift: boolean; toggle: boolean },
): { ids: string[]; anchor: string } {
  if (mods.shift && anchor !== null && order.includes(anchor)) {
    const a = order.indexOf(anchor);
    const b = order.indexOf(clicked);
    const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
    const ids = mods.toggle ? [...new Set([...current, ...range])] : range;
    return { ids: [clicked, ...ids.filter((id) => id !== clicked)], anchor };
  }
  if (mods.toggle) {
    const ids = current.includes(clicked)
      ? current.filter((id) => id !== clicked)
      : [clicked, ...current];
    return { ids, anchor: clicked };
  }
  return { ids: [clicked], anchor: clicked };
}
