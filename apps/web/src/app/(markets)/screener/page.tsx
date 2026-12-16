import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Screener } from '@/components/screener';

export const metadata: Metadata = {
  title: 'Market screener · Charting Platform',
  description:
    'Screen crypto, stocks, ETFs, forex, indices and commodities by price, change, volatility and volume, live.',
};

export default function ScreenerPage() {
  // useSearchParams needs a Suspense boundary for static rendering.
  return (
    <Suspense>
      <Screener />
    </Suspense>
  );
}
