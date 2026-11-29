import { create } from 'zustand';
import type { SeriesKind } from '@repo/chart-core';
import type { Interval } from '@repo/types';

interface WorkspaceState {
  ticker: string;
  interval: Interval;
  seriesKind: SeriesKind;
  theme: 'dark' | 'light';
  setInterval: (interval: Interval) => void;
  setSeriesKind: (kind: SeriesKind) => void;
  toggleTheme: () => void;
}

export const useWorkspace = create<WorkspaceState>()((set) => ({
  ticker: 'DEMO:RANDOMWALK',
  interval: '1h',
  seriesKind: 'candles',
  theme: 'dark',
  setInterval: (interval) => set({ interval }),
  setSeriesKind: (seriesKind) => set({ seriesKind }),
  toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
}));
