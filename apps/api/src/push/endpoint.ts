/** Push services operated by the major browsers (same list as services/alerts/src/push.rs). */
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'notify.windows.com',
  'push.apple.com',
];

/**
 * Browser-supplied push endpoints are untrusted URLs that the alerts service will POST to:
 * only HTTPS on a known push service, default port, no credentials.
 */
export function allowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  const host = url.hostname;
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
  );
}
