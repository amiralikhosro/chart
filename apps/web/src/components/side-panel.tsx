'use client';

import { useState } from 'react';
import { useAccess } from '@/lib/access';
import { useWorkspace } from '@/lib/store';
import { AlertsPanel } from './alerts-panel';
import { ObjectTree } from './object-tree';
import { OrderBook } from './order-book';
import { Watchlist } from './watchlist';

/** Right sidebar: watchlist, order book, alerts and the drawing list. */
export function SidePanel() {
  const { can } = useAccess();
  const [picked, setTab] = useState<'watchlist' | 'book' | 'alerts' | 'objects'>('watchlist');
  // Signing out on the Alerts tab falls back to the watchlist.
  const tab = picked === 'alerts' && !can('alerts') ? 'watchlist' : picked;
  const ticker = useWorkspace((s) => s.ticker);
  const setAlertDraft = useWorkspace((s) => s.setAlertDraft);
  const tabBtn = (id: typeof tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      onClick={() => setTab(id)}
      className={`flex-1 py-2.5 text-sm font-semibold transition-colors duration-[var(--duration-ui)] ease-[var(--ease-out)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${
        tab === id ? 'border-b-2 border-accent text-fg' : 'text-fg-muted hover:text-fg'
      }`}
    >
      {label}
    </button>
  );
  return (
    <aside className="flex min-h-0 flex-1 flex-col border-l border-border bg-surface">
      <div role="tablist" className="flex border-b border-border">
        {tabBtn('watchlist', 'Watchlist')}
        {tabBtn('book', 'Book')}
        {can('alerts') && tabBtn('alerts', 'Alerts')}
        {tabBtn('objects', 'Objects')}
      </div>
      {tab === 'watchlist' ? (
        <Watchlist />
      ) : tab === 'book' ? (
        <OrderBook />
      ) : tab === 'objects' ? (
        <ObjectTree />
      ) : (
        <AlertsPanel onCreate={() => setAlertDraft({ ticker })} />
      )}
    </aside>
  );
}
