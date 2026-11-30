/** Pointer-drag for floating chart chrome; returns the new offset from a press. */
export function startFloatDrag(
  e: PointerEvent,
  currentTarget: HTMLElement,
  origin: { x: number; y: number },
  onMove: (next: { x: number; y: number }) => void,
  onEnd?: () => void,
): void {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const startY = e.clientY;
  const ox = origin.x;
  const oy = origin.y;
  currentTarget.setPointerCapture(e.pointerId);
  const move = (ev: PointerEvent) => {
    onMove({ x: ox + (ev.clientX - startX), y: oy + (ev.clientY - startY) });
  };
  const up = (ev: PointerEvent) => {
    try {
      currentTarget.releasePointerCapture(ev.pointerId);
    } catch {
      /* already released */
    }
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    onEnd?.();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}
