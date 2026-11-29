'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

const H = 160;
const PAD = { top: 10, right: 8, bottom: 18, left: 8 };
const MAX_POINTS = 600;

/**
 * Strategy equity over time: one series, so no legend (the panel title names it); a
 * dashed baseline at the initial capital; crosshair + tooltip on hover.
 */
export function EquityCurve({
  equity,
  times,
  initial,
}: {
  equity: Float64Array;
  times: Float64Array;
  initial: number;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const box = useRef<HTMLElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  // Real pixel width, so the curve spans the panel without stretching text or strokes.
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [equity.length >= 2]);

  const { pts, min, max, idx } = useMemo(() => {
    const n = equity.length;
    const step = Math.max(1, Math.ceil(n / MAX_POINTS));
    const idx: number[] = [];
    for (let i = 0; i < n; i += step) idx.push(i);
    if (n && idx.at(-1) !== n - 1) idx.push(n - 1);
    let min = initial;
    let max = initial;
    for (const i of idx) {
      min = Math.min(min, equity[i]!);
      max = Math.max(max, equity[i]!);
    }
    const pad = (max - min) * 0.08 || 1;
    min -= pad;
    max += pad;
    const x = (k: number) =>
      PAD.left + (k / Math.max(1, idx.length - 1)) * (W - PAD.left - PAD.right);
    const y = (v: number) => PAD.top + (1 - (v - min) / (max - min)) * (H - PAD.top - PAD.bottom);
    return { pts: idx.map((i, k) => [x(k), y(equity[i]!)] as const), min, max, idx };
  }, [equity, initial, W]);

  if (pts.length < 2)
    return <p className="text-xs text-fg-muted">Not enough bars for an equity curve.</p>;
  const y = (v: number) => PAD.top + (1 - (v - min) / (max - min)) * (H - PAD.top - PAD.bottom);
  const line = pts
    .map(([px, py], k) => `${k ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`)
    .join('');
  const area = `${line}L${pts.at(-1)![0]},${H - PAD.bottom}L${pts[0]![0]},${H - PAD.bottom}Z`;
  const base = y(initial);
  const end = equity[equity.length - 1]!;
  const tone = end >= initial ? 'var(--color-up)' : 'var(--color-down)';
  const fmt = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  const date = (t: number) =>
    new Date(t * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  const onMove = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const fx = ((e.clientX - r.left) / r.width) * W;
    const k = Math.round(((fx - PAD.left) / (W - PAD.left - PAD.right)) * (pts.length - 1));
    setHover(Math.min(pts.length - 1, Math.max(0, k)));
  };
  const h = hover === null ? null : { k: hover, i: idx[hover]!, p: pts[hover]! };

  return (
    <figure ref={box} className="relative">
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        className="block"
        role="img"
        aria-label={`Equity from ${fmt(initial)} to ${fmt(end)}`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <line
          x1={PAD.left}
          x2={W - PAD.right}
          y1={base}
          y2={base}
          stroke="var(--color-fg-muted)"
          strokeDasharray="3 3"
          strokeWidth="1"
          opacity="0.6"
        />
        <path d={area} fill={tone} opacity="0.12" />
        <path d={line} fill="none" stroke={tone} strokeWidth="2" strokeLinejoin="round" />
        {h && (
          <>
            <line
              x1={h.p[0]}
              x2={h.p[0]}
              y1={PAD.top}
              y2={H - PAD.bottom}
              stroke="var(--color-fg-muted)"
              strokeWidth="1"
            />
            <circle
              cx={h.p[0]}
              cy={h.p[1]}
              r="4"
              fill={tone}
              stroke="var(--color-surface)"
              strokeWidth="2"
            />
          </>
        )}
        <text x={PAD.left} y={H - 4} fontSize="10" fill="var(--color-fg-muted)">
          {date(times[0]!)}
        </text>
        <text
          x={W - PAD.right}
          y={H - 4}
          fontSize="10"
          fill="var(--color-fg-muted)"
          textAnchor="end"
        >
          {date(times[times.length - 1]!)}
        </text>
      </svg>
      {h && (
        <div
          className="pointer-events-none absolute top-1 rounded-md border border-border bg-surface px-2 py-1 text-xs shadow-lg"
          style={{
            left: `${(h.p[0] / W) * 100}%`,
            transform: `translateX(${h.k > pts.length / 2 ? '-105%' : '5%'})`,
          }}
        >
          <div className="text-fg-muted">{date(times[h.i]!)}</div>
          <div className="font-mono text-fg">{fmt(equity[h.i]!)}</div>
        </div>
      )}
    </figure>
  );
}
