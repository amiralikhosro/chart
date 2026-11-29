import { LwcChart } from './lwc-adapter';
import type { ChartCore, ChartOptions } from './types';

export type {
  ChartCore,
  ChartOptions,
  ChartTheme,
  SeriesKind,
  StudyLine,
  StudySpec,
  Unsubscribe,
} from './types';

/** Factory so callers never construct a concrete renderer. Browser-only. */
export function createChartCore(container: HTMLElement, options: ChartOptions): ChartCore {
  return new LwcChart(container, options);
}
