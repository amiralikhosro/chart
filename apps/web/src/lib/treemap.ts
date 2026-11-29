/**
 * Squarified treemap (Bruls, Huizing & van Wijk 2000): lays items out in rows along the
 * shorter side of the remaining rectangle, adding an item to the current row only while
 * that improves the row's worst aspect ratio. Pure; areas are proportional to `value`.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Tile<T> extends Rect {
  item: T;
}

function worst(row: number[], side: number): number {
  const sum = row.reduce((a, b) => a + b, 0);
  const max = Math.max(...row);
  const min = Math.min(...row);
  const s2 = side * side;
  const sum2 = sum * sum;
  return Math.max((s2 * max) / sum2, sum2 / (s2 * min));
}

export function squarify<T>(items: T[], value: (item: T) => number, bounds: Rect): Tile<T>[] {
  const positive = items
    .map((item) => ({ item, v: value(item) }))
    .filter((d) => Number.isFinite(d.v) && d.v > 0)
    .sort((a, b) => b.v - a.v);
  const total = positive.reduce((a, d) => a + d.v, 0);
  if (!total || bounds.w <= 0 || bounds.h <= 0) return [];
  const scale = (bounds.w * bounds.h) / total;
  const areas = positive.map((d) => ({ item: d.item, a: d.v * scale }));

  const out: Tile<T>[] = [];
  let free = { ...bounds };
  let row: typeof areas = [];

  const layRow = () => {
    const sum = row.reduce((s, d) => s + d.a, 0);
    const horizontal = free.w >= free.h; // row runs along the shorter side (vertical strip)
    if (horizontal) {
      const stripW = sum / free.h;
      let y = free.y;
      for (const d of row) {
        const h = d.a / stripW;
        out.push({ item: d.item, x: free.x, y, w: stripW, h });
        y += h;
      }
      free = { x: free.x + stripW, y: free.y, w: free.w - stripW, h: free.h };
    } else {
      const stripH = sum / free.w;
      let x = free.x;
      for (const d of row) {
        const w = d.a / stripH;
        out.push({ item: d.item, x, y: free.y, w, h: stripH });
        x += w;
      }
      free = { x: free.x, y: free.y + stripH, w: free.w, h: free.h - stripH };
    }
    row = [];
  };

  for (const d of areas) {
    const side = Math.min(free.w, free.h);
    const current = row.map((r) => r.a);
    if (row.length === 0 || worst([...current, d.a], side) <= worst(current, side)) {
      row.push(d);
    } else {
      layRow();
      row.push(d);
    }
  }
  if (row.length) layRow();
  return out;
}
