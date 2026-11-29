'use client';

import { useId, useMemo, useState } from 'react';

const W = 800;
const H = 220;
const PAD = { l: 8, r: 64, t: 8, b: 22 };

interface Props {
  times: number[];
  closes: number[];
  precision: number;
}

function niceTicks(min: number, max: number, count = 4): number[] {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-12; v += step) out.push(v);
  return out;
}

/** Single-series line of daily closes with a crosshair tooltip. Rendered in the page's SSR HTML. */
export function PriceHistory({ times, closes, precision }: Props) {
  const gradient = useId();
  const [hover, setHover] = useState<number | null>(null);
  const geo = useMemo(() => {
    if (closes.length < 2) return null;
    const min = Math.min(...closes);
    const max = Math.max(...closes);
    const pad = (max - min) * 0.06 || max * 0.01;
    const lo = min - pad;
    const hi = max + pad;
    const x = (i: number) => PAD.l + (i / (closes.length - 1)) * (W - PAD.l - PAD.r);
    const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    const line = closes
      .map((c, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(c).toFixed(1)}`)
      .join('');
    const area = `${line}L${x(closes.length - 1).toFixed(1)},${H - PAD.b}L${x(0).toFixed(1)},${H - PAD.b}Z`;
    const months: { i: number; label: string }[] = [];
    let last = -1;
    times.forEach((t, i) => {
      const d = new Date(t * 1000);
      const m = d.getUTCMonth();
      if (m !== last && d.getUTCDate() <= 7 && i > 0) {
        months.push({
          i,
          label: d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }),
        });
      }
      last = m;
    });
    return { x, y, line, area, ticks: niceTicks(lo, hi), months };
  }, [times, closes]);

  if (!geo) return <p className="py-10 text-center text-sm text-fg-muted">No daily history yet.</p>;
  const fmt = (v: number) =>
    v.toLocaleString('en-US', {
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    });
  const h = hover == null ? null : { i: hover, x: geo.x(hover), y: geo.y(closes[hover]!) };

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full touch-none select-none"
        role="img"
        aria-label={`Daily close from ${new Date(times[0]! * 1000).toISOString().slice(0, 10)} to ${new Date(times.at(-1)! * 1000).toISOString().slice(0, 10)}: ${fmt(closes[0]!)} to ${fmt(closes.at(-1)!)}`}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          const i = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (closes.length - 1));
          setHover(Math.max(0, Math.min(closes.length - 1, i)));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--color-accent)" stopOpacity="0.22" />
            <stop offset="1" stopColor="var(--color-accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {geo.ticks.map((t) => (
          <g key={t}>
            <line
              x1={PAD.l}
              x2={W - PAD.r}
              y1={geo.y(t)}
              y2={geo.y(t)}
              stroke="var(--color-border)"
              strokeWidth="1"
              opacity="0.6"
            />
            <text
              x={W - PAD.r + 6}
              y={geo.y(t) + 4}
              fontSize="11"
              fill="var(--color-fg-muted)"
              className="tabular-nums"
            >
              {fmt(t)}
            </text>
          </g>
        ))}
        {geo.months.map((m) => (
          <text
            key={m.i}
            x={geo.x(m.i)}
            y={H - 6}
            fontSize="11"
            textAnchor="middle"
            fill="var(--color-fg-muted)"
          >
            {m.label}
          </text>
        ))}
        <path d={geo.area} fill={`url(#${gradient})`} />
        <path
          d={geo.line}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        {h && (
          <g pointerEvents="none">
            <line
              x1={h.x}
              x2={h.x}
              y1={PAD.t}
              y2={H - PAD.b}
              stroke="var(--color-fg-muted)"
              strokeDasharray="3 3"
            />
            <circle
              cx={h.x}
              cy={h.y}
              r="4.5"
              fill="var(--color-accent)"
              stroke="var(--color-surface)"
              strokeWidth="2"
            />
          </g>
        )}
      </svg>
      {h && (
        <div
          role="tooltip"
          className="pointer-events-none absolute top-0 rounded-md border border-border bg-surface-raised px-2 py-1 text-xs tabular-nums shadow"
          style={{
            left: `${(h.x / W) * 100}%`,
            transform: h.x > W / 2 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)',
          }}
        >
          <div className="text-fg-muted">
            {new Date(times[h.i]! * 1000).toLocaleDateString('en-US', {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              timeZone: 'UTC',
            })}
          </div>
          <div className="font-medium">{fmt(closes[h.i]!)}</div>
        </div>
      )}
    </div>
  );
}
