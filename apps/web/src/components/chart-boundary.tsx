'use client';

import { Component, type ReactNode } from 'react';
import { useWorkspace } from '@/lib/store';

interface Props {
  id: string;
  /** Changes when the chart shows something else: worth another try. */
  resetKey: string;
  children: ReactNode;
}

class Boundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey)
      this.setState({ failed: false });
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        onPointerDownCapture={() => useWorkspace.getState().setActiveChart(this.props.id)}
        className="absolute inset-0 grid place-content-center justify-items-center gap-3 p-4 text-center text-sm"
      >
        <p className="text-fg-muted">This chart stopped working.</p>
        <button
          type="button"
          onClick={() => this.setState({ failed: false })}
          className="h-8 rounded-md border border-border px-3 hover:bg-surface-raised"
        >
          Reload chart
        </button>
      </div>
    );
  }
}

/** Keeps one chart's failure inside its own cell: the rest of the grid goes on. */
export function ChartBoundary({ id, children }: Omit<Props, 'resetKey'>) {
  const resetKey = useWorkspace((s) => {
    const c = s.charts.find((x) => x.id === id);
    return `${c?.ticker}|${c?.interval}|${s.layoutRevision}`;
  });
  return (
    <Boundary id={id} resetKey={resetKey}>
      {children}
    </Boundary>
  );
}
