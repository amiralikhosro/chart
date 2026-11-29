'use client';

/** Market pages: an API or network failure (not an unknown symbol, which is a 404). */
export default function MarketError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-16 text-center">
      <h1 className="text-lg font-semibold">Market data is unavailable right now</h1>
      <p className="text-sm text-fg-muted">
        The data service didn&apos;t answer. This is usually brief.
      </p>
      <button
        type="button"
        onClick={reset}
        className="h-8 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
      >
        Try again
      </button>
    </div>
  );
}
