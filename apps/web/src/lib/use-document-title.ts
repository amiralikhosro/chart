import { useEffect, useMemo } from 'react';
import { autoPrecision, formatPct, formatPrice, symbolOf } from './format';
import { useLiveQuotes } from './use-quotes';

export const APP_NAME = 'Charting Platform';

/** "BTCUSDT 60,239.98 ▲ +1.46%" (the symbol alone until a price arrives). */
export function priceTitle(
  ticker: string,
  price?: number,
  changePct?: number,
  precision?: number,
): string {
  const sym = symbolOf(ticker);
  if (price === undefined) return `${sym} · ${APP_NAME}`;
  const p = formatPrice(price, precision ?? autoPrecision(price));
  if (changePct === undefined) return `${sym} ${p} · ${APP_NAME}`;
  return `${sym} ${p} ${changePct >= 0 ? '▲' : '▼'} ${formatPct(changePct)} · ${APP_NAME}`;
}

/** The tab title follows the selected symbol, its live price and day change. */
export function useDocumentTitle(ticker: string): void {
  const tickers = useMemo(() => [ticker], [ticker]);
  const quote = useLiveQuotes(tickers)(ticker);
  const title = priceTitle(ticker, quote?.price, quote?.changePct, quote?.pricePrecision);
  useEffect(() => {
    document.title = title;
    // Next.js streams page metadata and may write <title> after this effect: put ours back.
    const keep = new MutationObserver(() => {
      if (document.title !== title) document.title = title;
    });
    keep.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => keep.disconnect();
  }, [title]);
  // Back to the app name when the chart page goes away.
  useEffect(() => () => void (document.title = APP_NAME), []);
}
