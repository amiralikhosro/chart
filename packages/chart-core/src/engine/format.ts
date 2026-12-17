/** Number formats for axes, labels and the drawing tools. */

export interface PriceFormatter {
  format(v: number): string;
}

export function priceFormatter(precision: number): PriceFormatter {
  const p = Math.max(0, Math.min(20, Math.round(precision)));
  return {
    format: (v) => (Number.isFinite(v) ? withMinus(group(v.toFixed(p))) : ''),
  };
}

/** 1.23K / 4.5M / 7.89B; small values keep two decimals. */
export function volumeFormatter(): PriceFormatter {
  return {
    format(v) {
      if (!Number.isFinite(v)) return '';
      const a = Math.abs(v);
      const s =
        a >= 1e9
          ? `${trim((v / 1e9).toFixed(2))}B`
          : a >= 1e6
            ? `${trim((v / 1e6).toFixed(2))}M`
            : a >= 1e3
              ? `${trim((v / 1e3).toFixed(2))}K`
              : trim(v.toFixed(2));
      return withMinus(s);
    },
  };
}

export function percentFormatter(): PriceFormatter {
  return { format: (v) => (Number.isFinite(v) ? `${withMinus(v.toFixed(2))}%` : '') };
}

/** 65000.5 → 65,000.5 (integer part only). */
function group(s: string): string {
  const dot = s.indexOf('.');
  const int = dot < 0 ? s : s.slice(0, dot);
  if (int.replace('-', '').length <= 3) return s;
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (dot < 0 ? '' : s.slice(dot));
}

function trim(s: string): string {
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

/** A real minus sign reads better on axes than a hyphen. */
function withMinus(s: string): string {
  if (!s.startsWith('-')) return s;
  // -0.00 is just 0.00.
  return /^-[0.]+[A-Z%]?$/.test(s) ? s.slice(1) : `−${s.slice(1)}`;
}
