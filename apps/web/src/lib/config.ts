/**
 * Browser-facing service URLs. Prefer the page hostname so the same build works on
 * localhost and on LAN phones (`http://192.168.x.x:3000` → api/gateway on that host).
 * `NEXT_PUBLIC_*` still wins when set (SSR + explicit overrides).
 */
function publicUrl(
  envValue: string | undefined,
  kind: 'http' | 'ws',
  port: number,
  path = '',
): string {
  if (envValue && typeof window !== 'undefined') {
    // A dev URL pinned to one local address (e.g. the LAN IP) breaks the session cookie when
    // the page is opened on another (localhost): they are different sites. Between local
    // hosts, follow the page's host and keep the configured port and path.
    const url = new URL(envValue);
    if (isLocalHost(url.hostname) && isLocalHost(window.location.hostname)) {
      url.hostname = window.location.hostname;
      return url.toString().replace(/\/$/, '');
    }
  }
  if (envValue) return envValue;
  if (typeof window === 'undefined') {
    return kind === 'ws' ? `ws://localhost:${port}${path}` : `http://localhost:${port}${path}`;
  }
  const secure = window.location.protocol === 'https:';
  const scheme = kind === 'ws' ? (secure ? 'wss' : 'ws') : secure ? 'https' : 'http';
  return `${scheme}://${window.location.hostname}:${port}${path}`;
}

export const API_URL = publicUrl(process.env.NEXT_PUBLIC_API_URL, 'http', 4000);
export const GATEWAY_URL = publicUrl(process.env.NEXT_PUBLIC_GATEWAY_URL, 'ws', 4100, '/ws');

/** localhost, loopback and private IPv4 addresses (dev machines and LAN phones). */
export function isLocalHost(host: string): boolean {
  return (
    host === 'localhost' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}
