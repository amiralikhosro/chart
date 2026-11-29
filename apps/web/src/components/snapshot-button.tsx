'use client';

import { Button } from '@repo/ui';
import { symbolOf } from '@/lib/format';
import { useWorkspace } from '@/lib/store';
import { useToasts } from '@/lib/toasts';
import { ToolIcon } from './tool-icons';

/** Saves a PNG of the active chart and copies a link that opens the same symbol. */
export function SnapshotButton() {
  const take = async () => {
    const s = useWorkspace.getState();
    const blob = await s.chart?.snapshot();
    if (!blob) return;
    const name = `${symbolOf(s.ticker)}-${s.interval}-${new Date().toISOString().slice(0, 16).replace(':', '')}.png`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const link = `${window.location.origin}/?${new URLSearchParams({ symbol: s.ticker })}`;
    try {
      await navigator.clipboard.writeText(link);
      useToasts
        .getState()
        .push({ title: 'Snapshot saved', body: `${name} · link copied`, tone: 'info' });
    } catch {
      useToasts.getState().push({ title: 'Snapshot saved', body: name, tone: 'info' });
    }
  };
  return (
    <Button
      variant="ghost"
      onClick={() => void take()}
      aria-label="Snapshot"
      title="Download a PNG of the chart and copy its link"
    >
      <ToolIcon tool="camera" />
    </Button>
  );
}
