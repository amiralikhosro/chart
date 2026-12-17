'use client';

/** Last resort for any page, the chart included: the workspace itself is saved as it changes. */
export default function PageError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-32 text-center">
      <h1 className="text-lg font-semibold">Something went wrong on this page</h1>
      <p className="text-sm text-fg-muted">
        Your layouts and drawings are safe. Loading the page again usually fixes it.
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
