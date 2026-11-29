import { describe, expect, it } from 'vitest';
import { allowedPushEndpoint } from './endpoint';

describe('allowedPushEndpoint', () => {
  it('accepts the browser push services', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://wns2-db5p.notify.windows.com/w/?token=1',
      'https://web.push.apple.com/QGx',
    ])
      expect(allowedPushEndpoint(ok), ok).toBe(true);
  });

  it('refuses anything that could reach other hosts', () => {
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com.evil.test/x',
      'https://localhost/push',
      'https://169.254.169.254/latest',
      'https://fcm.googleapis.com:8443/x',
      'https://user:pw@fcm.googleapis.com/x',
      'not a url',
    ])
      expect(allowedPushEndpoint(bad), bad).toBe(false);
  });
});
