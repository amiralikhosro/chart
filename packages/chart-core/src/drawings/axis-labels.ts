/** One candidate price-axis label before dedupe. */
export interface PriceAxisCandidate {
  price: number;
  y: number;
  text: string;
  color: string;
  selected: boolean;
}

/**
 * Whether a drawing puts its point prices on the price axis. Box tools (rectangle, ranges)
 * only do so while selected or being placed; their corners are noise on the scale otherwise.
 */
export function showsAxisPrices(isBox: boolean, selected: boolean): boolean {
  return !isBox || selected;
}

/**
 * One label per price. When several drawings share a level, a selected drawing's color
 * wins so the active tool stays visible on the scale.
 */
export function mergePriceAxisLabels(
  entries: readonly PriceAxisCandidate[],
): PriceAxisCandidate[] {
  const byPrice = new Map<number, PriceAxisCandidate>();
  for (const e of entries) {
    const cur = byPrice.get(e.price);
    if (cur && (cur.selected || !e.selected)) continue;
    byPrice.set(e.price, e);
  }
  return [...byPrice.values()];
}
