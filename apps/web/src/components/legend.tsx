import type { Bar } from '@repo/types';
import { INDICATOR_BY_ID, supports } from '@/lib/indicators';
import { useWorkspace } from '@/lib/store';
import { formatPct, formatPrice, formatVolume, symbolOf } from '@/lib/format';

interface Props {
  ticker: string;
  interval: string;
  name: string | undefined;
  precision: number;
  bar: Bar | null;
  prev: Bar | undefined;
}

export function Legend({ ticker, interval, name, precision, bar, prev }: Props) {
  const ref = prev?.close ?? bar?.open;
  const change = bar && ref ? ((bar.close - ref) / ref) * 100 : null;
  const tone = change == null ? 'text-fg-muted' : change >= 0 ? 'text-up' : 'text-down';
  return (
    <div
      className="pointer-events-none absolute left-3 top-2 z-10 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 font-mono text-xs"
      data-testid="legend"
    >
      <span className="font-sans text-sm font-semibold text-fg">
        {symbolOf(ticker)} · {interval}
        {name && <span className="ml-2 font-normal text-fg-muted">{name}</span>}
      </span>
      {bar && (
        <span className={`flex gap-2 ${tone}`} data-testid="ohlc">
          <span>
            <span className="text-fg-muted">O</span> {formatPrice(bar.open, precision)}
          </span>
          <span>
            <span className="text-fg-muted">H</span> {formatPrice(bar.high, precision)}
          </span>
          <span>
            <span className="text-fg-muted">L</span> {formatPrice(bar.low, precision)}
          </span>
          <span>
            <span className="text-fg-muted">C</span> {formatPrice(bar.close, precision)}
          </span>
          {change != null && <span>{formatPct(change)}</span>}
          <span>
            <span className="text-fg-muted">Vol</span> {formatVolume(bar.volume)}
          </span>
        </span>
      )}
      <StudyChips />
    </div>
  );
}

function StudyChips() {
  const { studies, toggleStudy, interval } = useWorkspace();
  if (studies.length === 0) return null;
  return (
    <ul
      className="pointer-events-auto flex basis-full flex-wrap gap-1 font-sans"
      aria-label="Active indicators"
    >
      {studies.map((id) => {
        const def = INDICATOR_BY_ID.get(id);
        if (!def) return null;
        return (
          <li
            key={id}
            className={`flex items-center gap-1 rounded border border-border bg-surface/80 px-1.5 py-0.5 ${
              supports(def, interval) ? 'text-fg-muted' : 'text-fg-muted/50 line-through'
            }`}
          >
            {def.short}
            <button
              type="button"
              aria-label={`Remove ${def.name}`}
              onClick={() => toggleStudy(id)}
              className="text-fg-muted hover:text-down"
            >
              ×
            </button>
          </li>
        );
      })}
    </ul>
  );
}
