import type { Bar, Interval } from '@repo/types';
import { useWorkspace, type StudyInstance } from '@/lib/store';
import { StudyChips } from './study-chips';
import type { PaneRole } from '@/lib/second-timeframe';
import { exchangeOf, formatPct, formatPrice, formatVolume, symbolOf } from '@/lib/format';
import { CoinIcon } from './coin-icon';
import { UiIcon } from './ui-icons';

interface Props {
  compare: string[];
  studies: StudyInstance[];
  ticker: string;
  interval: string;
  name: string | undefined;
  precision: number;
  bar: Bar | null;
  prev: Bar | undefined;
  /** Brick chart parameter shown next to the symbol (null on time-based charts). */
  brick?: { kind: string; size: number } | null;
  /** Second-timeframe role of this pane (null when the chart isn't part of a pair). */
  role?: PaneRole | null;
}

const BRICK_LABEL: Record<string, string> = {
  renko: 'Renko box',
  'line-break': 'Line break',
  kagi: 'Kagi reversal',
  pnf: 'P&F box',
  range: 'Range',
};

export function Legend({
  compare,
  studies,
  ticker,
  interval,
  name,
  precision,
  bar,
  prev,
  brick,
  role = null,
}: Props) {
  const ref = prev?.close ?? bar?.open;
  const change = bar && ref ? ((bar.close - ref) / ref) * 100 : null;
  const tone = change == null ? 'text-fg-muted' : change >= 0 ? 'text-up' : 'text-down';
  return (
    <div
      className="@container pointer-events-none absolute left-3 right-20 top-2 z-10 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 overflow-hidden font-mono text-xs"
      data-testid="legend"
    >
      <span className="font-sans text-base font-semibold text-fg">
        {role && (
          <span
            data-testid="pane-role"
            className={`mr-1.5 rounded border px-1 py-px align-middle text-2xs font-medium uppercase tracking-wide ${
              role === 'secondary' ? 'border-accent text-accent' : 'border-border text-fg-muted'
            }`}
          >
            {role === 'secondary' ? '2nd TF' : 'Primary'}
          </span>
        )}
        <CoinIcon ticker={ticker} size={16} className="mr-1.5 inline-block align-[-3px]" />
        {symbolOf(ticker)} · {interval}
        <span className="ml-1.5 font-normal text-fg-muted" data-testid="legend-exchange">
          {exchangeOf(ticker)}
        </span>
        {brick && (
          <span className="ml-2 font-normal text-fg-muted" data-testid="brick-info">
            {BRICK_LABEL[brick.kind]}{' '}
            {brick.kind === 'line-break' ? brick.size : formatPrice(brick.size, precision)}
          </span>
        )}
        {/* Narrow charts (6/8-chart layouts) keep only what identifies them. */}
        {name && <span className="ml-2 font-normal text-fg-muted @max-md:hidden">{name}</span>}
      </span>
      {bar && (
        <span className={`flex gap-2 ${tone}`} data-testid="ohlc">
          <span className="@max-md:hidden">
            <span className="text-fg-muted">O</span> {formatPrice(bar.open, precision)}
          </span>
          <span className="@max-md:hidden">
            <span className="text-fg-muted">H</span> {formatPrice(bar.high, precision)}
          </span>
          <span className="@max-md:hidden">
            <span className="text-fg-muted">L</span> {formatPrice(bar.low, precision)}
          </span>
          <span>
            <span className="text-fg-muted">C</span> {formatPrice(bar.close, precision)}
          </span>
          {change != null && <span>{formatPct(change)}</span>}
          <span className="@max-md:hidden">
            <span className="text-fg-muted">Vol</span> {formatVolume(bar.volume)}
          </span>
        </span>
      )}
      {compare.length > 0 && <CompareChips compare={compare} />}
      <StudyChips studies={studies} interval={interval as Interval} />
    </div>
  );
}

function CompareChips({ compare }: { compare: string[] }) {
  const removeCompare = useWorkspace((s) => s.removeCompare);
  return (
    <ul
      className="pointer-events-auto flex basis-full flex-wrap gap-1 font-sans"
      aria-label="Compared symbols"
    >
      {compare.map((t) => (
        <li
          key={t}
          className="flex items-center rounded border border-border bg-surface/80 pl-1.5 pr-0.5 text-xs text-fg-muted"
        >
          vs {symbolOf(t)}
          <button
            type="button"
            aria-label={`Stop comparing ${symbolOf(t)}`}
            onClick={() => removeCompare(t)}
            className="grid size-6 place-items-center rounded hover:text-down pointer-coarse:size-8"
          >
            <UiIcon name="close" size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
}
