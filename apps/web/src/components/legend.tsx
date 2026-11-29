import type { Bar } from '@repo/types';
import type { Interval } from '@repo/types';
import type { StudyInstance } from '@/lib/store';
import { StudyChips } from './study-chips';
import { formatPct, formatPrice, formatVolume, symbolOf } from '@/lib/format';

interface Props {
  studies: StudyInstance[];
  ticker: string;
  interval: string;
  name: string | undefined;
  precision: number;
  bar: Bar | null;
  prev: Bar | undefined;
}

export function Legend({ studies, ticker, interval, name, precision, bar, prev }: Props) {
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
      <StudyChips studies={studies} interval={interval as Interval} />
    </div>
  );
}
