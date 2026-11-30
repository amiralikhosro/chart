/**
 * The one font family for everything drawn on chart canvases (axes, legends on canvas,
 * drawing labels, script labels), so canvas text matches the app's UI font. The engine
 * sets it from its container's computed `font-family` when it mounts.
 */
let family = 'ui-sans-serif, system-ui, sans-serif';

export function setChartFontFamily(value: string): void {
  if (value.trim()) family = value;
}

/** A canvas `font` shorthand in the chart family, e.g. `chartFont(12)`, `chartFont(12, 600)`. */
export function chartFont(px: number, weight?: number): string {
  return `${weight ? `${weight} ` : ''}${px}px ${family}`;
}
