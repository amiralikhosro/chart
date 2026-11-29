import type { PriceLineSpec } from '@repo/chart-core';
import type { PaperOrder, PaperState } from '@repo/types';
import type { Palette } from './indicators';

const PREFIX = 'paper-order:';

/** Order id of a working-order price line (null for other lines). */
export const orderIdOfLine = (lineId: string) =>
  lineId.startsWith(PREFIX) ? lineId.slice(PREFIX.length) : null;

function orderTitle(o: PaperOrder): string {
  if (o.parentId) return `${o.type === 'limit' ? 'TP' : 'SL'} ${o.qty}`;
  if (o.type === 'market') return `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.qty} mkt`;
  return `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.type} ${o.qty}`;
}

/**
 * Price lines for the paper position (solid, at the entry) and working orders (dashed,
 * draggable) on one symbol.
 */
export function tradeLines(
  state: PaperState | undefined,
  ticker: string,
  palette: Pick<Palette, 'up' | 'down'>,
): PriceLineSpec[] {
  if (!state) return [];
  const lines: PriceLineSpec[] = [];
  const pos = state.positions.find((p) => p.ticker === ticker);
  if (pos) {
    lines.push({
      id: `paper-position:${ticker}`,
      price: pos.avgPrice,
      color: pos.qty > 0 ? palette.up : palette.down,
      title: `${pos.qty > 0 ? 'Long' : 'Short'} ${Math.abs(pos.qty)}`,
      lineWidth: 2,
    });
  }
  for (const o of state.openOrders) {
    const price = o.limitPrice ?? o.stopPrice;
    if (o.ticker !== ticker || price == null) continue;
    lines.push({
      id: `${PREFIX}${o.id}`,
      price,
      color: o.side === 'buy' ? palette.up : palette.down,
      title: orderTitle(o),
      dashed: true,
      draggable: true,
    });
  }
  return lines;
}
