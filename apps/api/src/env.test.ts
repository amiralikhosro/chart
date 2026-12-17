import { describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { isPrivateHost, loadEnv } from './env';

const base = {
  DATABASE_URL: 'postgres://a:b@localhost:5432/x',
  REDIS_URL: 'redis://localhost:6379',
  WEB_ORIGIN: 'http://localhost:3000,http://192.168.1.7:3000',
  BETTER_AUTH_URL: 'http://192.168.1.7:4000',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
};

describe('loadEnv', () => {
  it('refuses fixed sign-in codes on a public address', () => {
    expect(() => loadEnv(base)).not.toThrow();
    const open = { ...base, BETTER_AUTH_URL: 'https://api.example.com' };
    expect(() => loadEnv(open)).toThrow(/NODE_ENV=production/);
    expect(() => loadEnv({ ...base, WEB_ORIGIN: 'http://8.8.8.8:3000' })).toThrow();
    expect(() => loadEnv({ ...open, NODE_ENV: 'production' })).not.toThrow();
  });

  it('tells private hosts from public ones', () => {
    for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '172.20.0.1', '[::1]', 'pc.local'])
      expect(isPrivateHost(h), h).toBe(true);
    for (const h of ['example.com', '172.32.0.1', '8.8.8.8', '10.evil.com'])
      expect(isPrivateHost(h), h).toBe(false);
  });

  it('refuses the placeholders of the example files', () => {
    const secret = 'REPLACE_WITH_openssl_rand_base64_32_chars';
    expect(() => loadEnv({ ...base, BETTER_AUTH_SECRET: secret })).toThrow();
  });

  it('reads the proxies to trust', () => {
    expect(loadEnv(base).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(loadEnv({ ...base, TRUST_PROXY: '127.0.0.1, 10.0.0.0/8' }).TRUST_PROXY).toEqual([
      '127.0.0.1',
      '10.0.0.0/8',
    ]);
  });
});

describe('trustProxy', () => {
  it('takes the client address from the proxy only when one is configured', async () => {
    const ipWith = async (trustProxy: number | false) => {
      const app = await buildApp({
        webOrigin: 'http://localhost:3000',
        probes: { db: async () => {}, redis: async () => {} },
        trustProxy,
      });
      app.get('/ip', (req) => ({ ip: req.ip }));
      const res = await app.inject({
        url: '/ip',
        remoteAddress: '10.0.0.2',
        // The first entry is what a client could have sent itself.
        headers: { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' },
      });
      return (res.json() as { ip: string }).ip;
    };
    expect(await ipWith(false)).toBe('10.0.0.2');
    expect(await ipWith(1)).toBe('203.0.113.9');
  });
});
