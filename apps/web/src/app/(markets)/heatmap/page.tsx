import type { Metadata } from 'next';
import { Heatmap } from '@/components/heatmap';

export const metadata: Metadata = {
  title: 'Crypto heatmap · Charting Platform',
  description:
    'The crypto market at a glance: pairs sized by 24h volume and colored by price change.',
};

export default function HeatmapPage() {
  return <Heatmap />;
}
