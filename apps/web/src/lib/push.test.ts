import { describe, expect, it } from 'vitest';
import { pushSupported, urlBase64ToBytes } from './push';

describe('push helpers', () => {
  it('decodes base64url VAPID keys (no padding, URL alphabet)', () => {
    const bytes = new Uint8Array([4, 251, 255, 0, 62, 63]);
    const b64url = Buffer.from(bytes).toString('base64url');
    expect(b64url).toMatch(/[-_]/);
    expect(Array.from(urlBase64ToBytes(b64url))).toEqual(Array.from(bytes));
  });

  it('reports no support outside a browser', () => {
    expect(pushSupported()).toBe(false);
  });
});
