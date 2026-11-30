'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const LINKS = [
  { href: '/', label: 'Chart' },
  { href: '/screener', label: 'Screener' },
  { href: '/heatmap', label: 'Heatmap' },
] as const;

/** Top-level navigation between the chart workspace and the market pages. */
export function SiteNav({ className = '' }: { className?: string }) {
  const path = usePathname();
  return (
    <nav aria-label="Main" className={`flex items-center gap-0.5 ${className}`}>
      {LINKS.map(({ href, label }) => {
        const current = href === '/' ? path === '/' : path.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? 'page' : undefined}
            className={`rounded-md px-2.5 py-1.5 text-sm transition-colors duration-[var(--duration-ui)] ease-[var(--ease-out)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              current
                ? 'bg-surface-raised text-fg'
                : 'text-fg-muted hover:bg-surface-raised hover:text-fg'
            }`}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
