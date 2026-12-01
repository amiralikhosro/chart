'use client';

import { memo, useState } from 'react';
import { baseOfTicker, coinIconSrc } from '@/lib/coin-icon';

/**
 * Round coin glyph for a base asset ("BTC") or full ticker ("BINANCE:BTCUSDT"). Local SVGs
 * (public/coins); assets without one, or a failed load, get an initials badge. Fixed size
 * and lazy-loaded so long lists neither shift nor fetch off-screen icons.
 */
export const CoinIcon = memo(function CoinIcon({
  ticker,
  base,
  size = 20,
  className = '',
}: {
  ticker?: string;
  base?: string;
  size?: number;
  className?: string;
}) {
  const asset = (base ?? (ticker ? baseOfTicker(ticker) : '')).toUpperCase();
  const src = coinIconSrc(asset);
  const [failed, setFailed] = useState<string | null>(null);
  const style = { width: size, height: size };
  if (src && failed !== src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailed(src)}
        className={`shrink-0 rounded-full ${className}`}
        style={style}
      />
    );
  }
  const initials = asset.replace(/^\d+/, '').slice(0, size >= 24 ? 3 : 2) || '?';
  return (
    <span
      aria-hidden
      className={`grid shrink-0 select-none place-items-center rounded-full bg-surface-raised font-semibold uppercase text-fg-muted ${className}`}
      style={{ ...style, fontSize: Math.max(8, Math.round(size * 0.4)) }}
    >
      {initials}
    </span>
  );
});
