import { API_URL } from './config';

/** What the push toggle shows. */
export type PushState =
  | 'unsupported' // no service workers / Push API (or not a secure context)
  | 'unavailable' // the server has no VAPID key
  | 'denied' // the user blocked notifications for this site
  | 'off'
  | 'on';

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

async function publicKey(): Promise<string | null> {
  const res = await fetch(`${API_URL}/v1/push/key`);
  if (!res.ok) return null;
  return ((await res.json()) as { publicKey: string | null }).publicKey;
}

/** base64url → bytes, as PushManager wants the VAPID key. */
export function urlBase64ToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = (s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return (
    (await navigator.serviceWorker.getRegistration('/')) ??
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
  );
}

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (!(await publicKey())) return 'unavailable';
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return 'off';
  // The browser keeps its subscription across sign-ins: it must belong to who is signed in now.
  await send('POST', sub.toJSON()).catch(() => undefined);
  return 'on';
}

async function send(method: 'POST' | 'DELETE', body: unknown): Promise<void> {
  const res = await fetch(`${API_URL}/v1/push/subscriptions`, {
    method,
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok && res.status !== 204) {
    const b = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(b.message ?? `Push request failed (${res.status})`);
  }
}

/** Asks permission (call from a click), subscribes this browser and saves it for the user. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const key = await publicKey();
  if (!key) return 'unavailable';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToBytes(key),
    }));
  await send('POST', sub.toJSON());
  return 'on';
}

export async function disablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await send('DELETE', { endpoint: sub.endpoint }).catch(() => undefined);
    await sub.unsubscribe();
  }
  return 'off';
}
