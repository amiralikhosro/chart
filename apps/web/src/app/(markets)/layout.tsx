import type { ReactNode } from 'react';
import { MarketShell } from '@/components/market-shell';

export default function MarketsLayout({ children }: { children: ReactNode }) {
  return <MarketShell>{children}</MarketShell>;
}
