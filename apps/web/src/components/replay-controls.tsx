'use client';

import { useEffect, useState } from 'react';
import { UiIcon } from './ui-icons';

const SPEEDS = [1, 3, 10];

/** Bar replay transport: play/pause, step, speed, exit. Esc also exits. */
export function ReplayControls({
  cursor,
  total,
  onStep,
  onExit,
}: {
  cursor: number;
  total: number;
  onStep: (n: number) => void;
  onExit: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const atEnd = cursor >= total - 1;

  useEffect(() => {
    if (!playing || atEnd) return;
    const t = setInterval(() => onStep(1), 1000 / speed);
    return () => clearInterval(t);
  }, [playing, speed, atEnd, onStep]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onExit();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onExit]);

  const btn =
    'grid h-8 min-w-8 place-items-center rounded-md px-2 text-sm hover:bg-surface-raised disabled:opacity-40';
  return (
    <div
      role="toolbar"
      aria-label="Bar replay"
      className="absolute bottom-10 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 shadow-xl"
    >
      <span className="px-1 text-xs font-medium text-accent">Replay</span>
      <button
        type="button"
        className={btn}
        aria-label="Step back"
        onClick={() => onStep(-1)}
        disabled={cursor <= 1}
      >
        <UiIcon name="step-back" />
      </button>
      <button
        type="button"
        className={btn}
        aria-label={playing ? 'Pause' : 'Play'}
        onClick={() => setPlaying((p) => !p)}
        disabled={atEnd}
      >
        {playing && !atEnd ? <UiIcon name="pause" /> : <UiIcon name="play" />}
      </button>
      <button
        type="button"
        className={btn}
        aria-label="Step forward"
        onClick={() => onStep(1)}
        disabled={atEnd}
      >
        <UiIcon name="step-forward" />
      </button>
      <select
        aria-label="Replay speed"
        value={speed}
        onChange={(e) => setSpeed(Number(e.target.value))}
        className="h-8 rounded-md border border-border bg-bg px-1 text-sm"
      >
        {SPEEDS.map((s) => (
          <option key={s} value={s}>
            {s}×
          </option>
        ))}
      </select>
      <span className="px-2 font-mono text-xs text-fg-muted" data-testid="replay-progress">
        {cursor + 1}/{total}
      </span>
      <button type="button" className={btn} aria-label="Exit replay" onClick={onExit}>
        <UiIcon name="close" />
      </button>
    </div>
  );
}
