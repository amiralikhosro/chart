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
export function ToolIcon({
  tool,
}: {
  tool:
    | ToolId
    | 'cursor'
    | 'magnet'
    | 'trash'
    | 'eye'
    | 'eye-off'
    | 'lock'
    | 'list'
    | 'settings'
    | 'bell'
    | 'camera'
    | 'sun'
    | 'moon'
    | 'compare'
    | 'replay'
    | 'script'
    | 'trade'
    | 'templates'
    | 'star'
    | 'grip';
}) {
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
      case 'path':
        return (
          <g {...S}>
            <path d="M3 15l4-8 5 5 5-8" />
            {dot(3, 15)}
            {dot(7, 7)}
            {dot(12, 12)}
            {dot(17, 4)}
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
        // Levels with the measured move across them (bare lines read as a list menu).
        return (
          <g {...S}>
            <path d="M2 4h16M2 8.5h16M2 12h16M2 16h16" strokeWidth="1" />
            <path d="M4.5 16L15.5 4" strokeDasharray="2 2" />
            {dot(4.5, 16)}
            {dot(15.5, 4)}
          </g>
        );
      case 'price-range':
        return (
          <path
            {...S}
            d="M3 2.5h14M3 17.5h14M10 5v10M7.5 7.5L10 5l2.5 2.5M7.5 12.5L10 15l2.5-2.5"
          />
        );
      case 'date-range':
        return (
          <path
            {...S}
            d="M2.5 3v14M17.5 3v14M5 10h10M7.5 7.5L5 10l2.5 2.5M12.5 7.5L15 10l-2.5 2.5"
          />
        );
      case 'fixed-range-volume-profile':
        return (
          <g {...S}>
            <path d="M4 3v14M16 3v14" strokeDasharray="2 2" />
            <path d="M4 6h5M4 9h9M4 12h6M4 15h3" />
          </g>
        );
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
            <rect x="3" y="2.5" width="14" height="15" rx="1" />
            <path d="M3 12.5h14M10 10V5.5M7.5 8L10 5.5 12.5 8" />
          </g>
        );
      case 'short-position':
        return (
          <g {...S}>
            <rect x="3" y="2.5" width="14" height="15" rx="1" />
            <path d="M3 7.5h14M10 10v4.5M7.5 12l2.5 2.5 2.5-2.5" />
          </g>
        );
      case 'text':
        return <path {...S} d="M5 5h10M10 5v11M8 16h4" />;
      case 'trend-angle':
        return (
          <g {...S}>
            <path d="M3 16L16 5M3 16h13" />
            <path d="M9 16a6 6 0 00-1.4-3.9" />
          </g>
        );
      case 'info-line':
        return (
          <g {...S}>
            <path d="M3 17L15 7" />
            <rect x="11" y="2" width="7" height="4" rx="1" />
          </g>
        );
      case 'pitchfork':
        return (
          <g {...S}>
            <path d="M3 17L18 2M6.5 7.5l6 6M6.5 7.5L12 2M12.5 13.5L18 8" />
            {dot(3, 17)}
            {dot(6.5, 7.5)}
            {dot(12.5, 13.5)}
          </g>
        );
      case 'schiff-pitchfork':
        return (
          <g {...S}>
            <path d="M2 14L9 10M9 5v10M9 10l9-3M9 5l9-3M9 15l9-3" />
          </g>
        );
      case 'modified-schiff-pitchfork':
        return (
          <g {...S}>
            <path d="M2 16l3-4 4-2M9 5v10M9 10l9-2M9 5l9-2M9 15l9-2" />
          </g>
        );
      case 'ellipse':
        return <ellipse {...S} cx="10" cy="10" rx="8" ry="5" />;
      case 'circle':
        return (
          <g {...S}>
            <circle cx="10" cy="10" r="7" />
            {dot(10, 10)}
          </g>
        );
      case 'triangle':
        return <path {...S} d="M10 3l7 13H3z" />;
      case 'brush':
        return <path {...S} d="M3 15c3-1 3-6 6-6s2 5 5 4 2-6 3-8" />;
      case 'highlighter':
        return (
          <g {...S}>
            <path d="M12.5 3.5l4 4-7 7H5.5v-4z" />
            <path d="M3 17h14" />
          </g>
        );
      case 'fib-extension':
        return <path {...S} d="M2 17l5-8 3 4M10 3h8M10 7h8M10 11h8M10 15h8" />;
      case 'fib-channel':
        return <path {...S} d="M2 14l16-8M2 17l16-8M2 11l16-8" />;
      case 'fib-fan':
        return <path {...S} d="M3 17L18 3M3 17l15-6M3 17l15-2M3 17h15" />;
      case 'fib-time-zone':
        return <path {...S} d="M3 3v14M5 3v14M8 3v14M12 3v14M18 3v14" />;
      case 'fib-circles':
        return (
          <g {...S}>
            <circle cx="10" cy="10" r="3" />
            <circle cx="10" cy="10" r="5.5" />
            <circle cx="10" cy="10" r="8" />
          </g>
        );
      case 'gann-box':
        // The diagonals tell it from a table.
        return <path {...S} d="M3 3h14v14H3zM10 3v14M3 10h14M3 17L17 3M3 3l14 14" />;
      case 'gann-fan':
        return <path {...S} d="M3 17L17 3M3 17L17 10M3 17l7-14M3 17h14M3 17V3" />;
      case 'xabcd':
        return (
          <g {...S}>
            <path d="M2 16L6 4l4 8 4-6 4 10" />
            <path d="M2 16l8-4M6 4l8 2" strokeDasharray="2 2" />
          </g>
        );
      case 'abcd':
        return <path {...S} d="M2 15L8 5l4 7 6-9" />;
      case 'head-shoulders':
        return <path {...S} d="M1 16l3-7 3 5 3-11 3 11 3-5 3 7M5 13h11" />;
      case 'triangle-pattern':
        return <path {...S} d="M2 4l4 12 4-8 3 6 3-3M2 4l16 7M6 16l12-5" />;
      case 'three-drives':
        return <path {...S} d="M1 17l3-6 2 3 4-8 2 3 4-7 3 2" />;
      case 'elliott-impulse':
        return <path {...S} d="M1 17l4-8 3 4 5-11 2 5 4-4" />;
      case 'elliott-correction':
        return <path {...S} d="M2 4l6 9 4-5 6 9" />;
      case 'elliott-triangle':
        return <path {...S} d="M1 10l4-7 3 13 3-10 3 7 3-4 2 2" />;
      case 'elliott-combo':
        return <path {...S} d="M2 4l5 8 4-4 7 9" />;
      case 'callout':
        return <path {...S} d="M3 4h14v8H9l-4 4v-4H3z" />;
      case 'price-label':
        return <path {...S} d="M2 10l4-4h12v8H6z" />;
      case 'arrow-up':
        return <path {...S} d="M10 3l6 7h-4v7H8v-7H4z" />;
      case 'arrow-down':
        return <path {...S} d="M10 17l6-7h-4V3H8v7H4z" />;
      case 'flag':
        return <path {...S} d="M5 18V2M5 3h11l-3 4 3 4H5" />;
      case 'eye':
        return (
          <g {...S}>
            <path d="M1.5 10S5 4 10 4s8.5 6 8.5 6S15 16 10 16 1.5 10 1.5 10z" />
            <circle cx="10" cy="10" r="2.5" />
          </g>
        );
      case 'eye-off':
        return (
          <path {...S} d="M1.5 10S5 4 10 4s8.5 6 8.5 6S15 16 10 16 1.5 10 1.5 10zM3 17L17 3" />
        );
      case 'lock':
        return <path {...S} d="M5 9h10v8H5zM7 9V6a3 3 0 016 0v3" />;
      case 'list':
        return <path {...S} d="M7 5h10M7 10h10M7 15h10M3 5h.5M3 10h.5M3 15h.5" />;
      case 'settings':
        // A cog (toothed ring), distinct from the theme toggle's sun.
        return (
          <g {...S}>
            <circle cx="10" cy="10" r="2.5" />
            <path d="M8.6 2.5h2.8l.4 2.1 1.6.9 2-.8 1.4 2.4-1.6 1.4v1.9l1.6 1.4-1.4 2.4-2-.8-1.6.9-.4 2.1H8.6l-.4-2.1-1.6-.9-2 .8-1.4-2.4 1.6-1.4V9.1L3.2 7.7l1.4-2.4 2 .8 1.6-.9z" />
          </g>
        );
      case 'bell':
        return (
          <path {...S} d="M5 13.5V9a5 5 0 0110 0v4.5l1.5 1.5h-13zM8.2 16.5a1.9 1.9 0 003.6 0" />
        );
      case 'camera':
        return (
          <g {...S}>
            <path d="M2.5 6.5h3l1.5-2h6l1.5 2h3v9h-15z" />
            <circle cx="10" cy="10.8" r="2.8" />
          </g>
        );
      case 'sun':
        return (
          <g {...S}>
            <circle cx="10" cy="10" r="3.2" />
            <path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.4 1.4M14.3 14.3l1.4 1.4M4.3 15.7l1.4-1.4M14.3 5.7l1.4-1.4" />
          </g>
        );
      case 'compare':
        return <path {...S} d="M3 15l4-5 3 3 4-6 3 3M14 3h3v3M17 3l-4 4" />;
      case 'replay':
        return <path {...S} d="M4 10a6 6 0 106-6H6.5M8.5 1.8L6.2 4l2.3 2.2M9 7.5v5l3.5-2.5z" />;
      case 'script':
        return <path {...S} d="M7 5l-4 5 4 5M13 5l4 5-4 5M11 4l-2 12" />;
      case 'trade':
        return <path {...S} d="M4 7h11l-3-3M16 13H5l3 3" />;
      case 'moon':
        return <path {...S} d="M15.5 12.5A6.5 6.5 0 017.5 4.5a6.5 6.5 0 108 8z" />;
      case 'magnet':
        return <path {...S} d="M5 3v7a5 5 0 0010 0V3M5 6h3M12 6h3" />;
      case 'trash':
        return <path {...S} d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11" />;
      case 'templates':
        // Four tiles + a plus — saved drawing styles for this tool.
        return (
          <g {...S}>
            <path d="M3 3h5.5v5.5H3zM11.5 3H17v5.5h-5.5zM3 11.5H8.5V17H3z" />
            <path d="M14.25 11.5v5.5M11.5 14.25H17" />
          </g>
        );
      case 'star':
        return (
          <path
            {...S}
            d="M10 2.5l1.9 3.9 4.3.6-3.1 3 0.7 4.3L10 12.2 6.2 14.3l.7-4.3-3.1-3 4.3-.6z"
          />
        );
      case 'grip':
        return (
          <g fill="currentColor" stroke="none">
            <circle cx="7" cy="5" r="1.2" />
            <circle cx="13" cy="5" r="1.2" />
            <circle cx="7" cy="10" r="1.2" />
            <circle cx="13" cy="10" r="1.2" />
            <circle cx="7" cy="15" r="1.2" />
            <circle cx="13" cy="15" r="1.2" />
          </g>
        );
      default:
        // Never leave a toolbar button blank if a ToolId is added without an icon.
        return <path {...S} d="M4 4h12v12H4zM7 10h6" />;
    }
  })();
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden className="shrink-0">
      {body}
    </svg>
  );
}
