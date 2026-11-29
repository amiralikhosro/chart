import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Screener } from '@/components/screener';

export const metadata: Metadata = {
  title: 'Crypto screener · Charting Platform',
  description:
    'Screen every actively traded USDT crypto pair by price, 24h, weekly and monthly change, volatility and volume, live.',
};

export default function ScreenerPage() {
  // useSearchParams needs a Suspense boundary for static rendering.
  return (
    <Suspense>
      <Screener />
    </Suspense>
  );
}
