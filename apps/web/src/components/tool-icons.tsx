import type { ToolId } from '@repo/chart-core';

const S = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;
const dot = (cx: number, cy: number) => (
  <circle cx={cx} cy={cy} r="1.6" fill="currentColor" stroke="none" />
);

/** 20×20 line icons for drawing tools (original artwork). */
export function ToolIcon({ tool }: { tool: ToolId | 'cursor' | 'magnet' | 'trash' }) {
  const body = (() => {
    switch (tool) {
      case 'cursor':
        return <path {...S} d="M5 3l10 6.5-4.3 1.1 2.6 5-1.8.9-2.6-5L5 15z" />;
      case 'trend-line':
        return (
          <g {...S}>
            <path d="M4 16L16 4" />
            {dot(4, 16)}
            {dot(16, 4)}
          </g>
        );
      case 'ray':
        return (
          <g {...S}>
            <path d="M4 16L18 2" />
            {dot(4, 16)}
            {dot(10, 10)}
          </g>
        );
      case 'extended-line':
        return (
          <g {...S}>
            <path d="M1 19L19 1" />
            {dot(7, 13)}
            {dot(13, 7)}
          </g>
        );
      case 'arrow':
        return <path {...S} d="M4 16L16 4M10 4h6v6" />;
      case 'horizontal-line':
        return (
          <g {...S}>
            <path d="M1 10h18" />
            {dot(10, 10)}
          </g>
        );
      case 'horizontal-ray':
        return (
          <g {...S}>
            <path d="M6 10h13" />
            {dot(6, 10)}
          </g>
        );
      case 'vertical-line':
        return (
          <g {...S}>
            <path d="M10 1v18" />
            {dot(10, 10)}
          </g>
        );
      case 'cross-line':
        return <path {...S} d="M10 1v18M1 10h18" />;
      case 'rectangle':
        return <rect {...S} x="3.5" y="5.5" width="13" height="9" rx="0.5" />;
      case 'parallel-channel':
        return <path {...S} d="M2 12L12 4M8 17L18 9" />;
      case 'fib-retracement':
        return <path {...S} d="M3 4h14M3 8h14M3 12h14M3 16h14" />;
      case 'price-range':
        return <path {...S} d="M10 3v14M6 6l4-3 4 3M6 14l4 3 4-3" />;
      case 'date-range':
        return <path {...S} d="M3 10h14M6 6l-3 4 3 4M14 6l3 4-3 4" />;
      case 'date-price-range':
        return (
          <g {...S}>
            <rect x="4" y="4" width="12" height="12" />
            <path d="M10 4v12M4 10h12" />
          </g>
        );
      case 'long-position':
        return (
          <g {...S}>
            <path d="M3 11h14" />
            <rect x="5" y="4" width="10" height="7" />
            <path d="M8 8l2-2 2 2" />
          </g>
        );
      case 'short-position':
        return (
          <g {...S}>
            <path d="M3 9h14" />
            <rect x="5" y="9" width="10" height="7" />
            <path d="M8 12l2 2 2-2" />
          </g>
        );
      case 'text':
        return <path {...S} d="M5 5h10M10 5v11M8 16h4" />;
      case 'magnet':
        return <path {...S} d="M5 3v7a5 5 0 0010 0V3M5 6h3M12 6h3" />;
      case 'trash':
        return <path {...S} d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11" />;
    }
  })();
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
      {body}
    </svg>
  );
}
