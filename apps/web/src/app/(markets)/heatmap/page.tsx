import type { Metadata } from 'next';
import { Heatmap } from '@/components/heatmap';

export const metadata: Metadata = {
  title: 'Market heatmap · Charting Platform',
  description:
    'Crypto, stocks, and commodities at a glance: symbols sized by 24h volume and colored by price change.',
};

export default function HeatmapPage() {
  return <Heatmap />;
}
