/**
 * An EventSource that survives what the browser gives up on: after a non-retryable error
 * (HTTP 401/5xx, wrong content type) the browser closes the stream for good, so we reopen
 * it with backoff. Handlers get parsed JSON; a malformed event is skipped, never thrown.
 */
export function openEventStream(
  url: string,
  handlers: { events: Record<string, (data: unknown) => void>; onOpen?: () => void },
  opts: { minDelayMs?: number; maxDelayMs?: number } = {},
): () => void {
  const min = opts.minDelayMs ?? 2_000;
  const max = opts.maxDelayMs ?? 60_000;
  let delay = min;
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const connect = () => {
    source = new EventSource(url, { withCredentials: true });
    for (const [name, fn] of Object.entries(handlers.events)) {
      source.addEventListener(name, (e) => {
        let data: unknown;
        try {
          data = JSON.parse((e as MessageEvent<string>).data);
        } catch {
          return;
        }
        fn(data);
      });
    }
    source.addEventListener('open', () => {
      delay = min;
      handlers.onOpen?.();
    });
    source.addEventListener('error', () => {
      // CONNECTING: the browser retries by itself. CLOSED: it gave up; we retry.
      if (closed || source?.readyState !== EventSource.CLOSED) return;
      source.close();
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, max);
    });
  };
  connect();
  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    source?.close();
  };
}
