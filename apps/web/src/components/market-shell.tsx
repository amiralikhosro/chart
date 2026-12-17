'use client';

import { useEffect, type ReactNode } from 'react';
import { Button } from '@repo/ui';
import { useWorkspace } from '@/lib/store';
import { startTabSync } from '@/lib/tab-sync';
import { SiteNav } from './site-nav';
import { ToolIcon } from './tool-icons';

/** Chrome for the market pages (screener, heatmap, symbol pages): nav + theme. */
export function MarketShell({ children }: { children: ReactNode }) {
  const theme = useWorkspace((s) => s.theme);
  const toggleTheme = useWorkspace((s) => s.toggleTheme);
  useEffect(() => {
    void useWorkspace.persist.rehydrate();
    return startTabSync();
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 flex items-center gap-2 border-b border-border bg-surface px-3 py-1.5">
        <SiteNav />
        <Button
          variant="ghost"
          className="ml-auto"
          onClick={toggleTheme}
          aria-label={`${theme === 'dark' ? 'Light' : 'Dark'} theme`}
          title={`${theme === 'dark' ? 'Light' : 'Dark'} theme`}
        >
          <ToolIcon tool={theme === 'dark' ? 'sun' : 'moon'} />
        </Button>
      </header>
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
