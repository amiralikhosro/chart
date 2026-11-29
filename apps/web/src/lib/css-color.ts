let ctx: CanvasRenderingContext2D | null = null;

/**
 * Resolves any CSS color (oklch, color-mix, named…) to `rgba()` by painting one pixel.
 * Canvas chart renderers only understand sRGB strings.
 */
export function resolveColor(color: string, alpha = 1): string {
  ctx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!ctx) return color;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${(((a ?? 255) / 255) * alpha).toFixed(3)})`;
}
