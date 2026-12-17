import { mailLimiter } from './auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import type { Env } from '../env';
import { createAuth, cleanName, NAME_MAX } from '../lib/auth';
import { DEV_OTP, createMailer, type Mail } from '../lib/mailer';

const ORIGIN = 'http://localhost:3000';
const env = {
  NODE_ENV: 'test',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost:4000',
  webOrigins: [ORIGIN],
} as Env;

async function setup() {
  const store: Record<string, unknown[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const sent: Mail[] = [];
  const auth = createAuth(null, env, {
    database: memoryAdapter(store) as never,
    mailer: { send: async (m) => void sent.push(m) },
  });
  const app = await buildApp({
    webOrigin: ORIGIN,
    probes: { db: async () => true, redis: async () => true },
    auth,
  });
  const post = (path: string, body: unknown, cookie?: string) =>
    app.inject({
      method: 'POST',
      url: `/api/auth${path}`,
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      payload: JSON.stringify(body),
    });
  // Mail is sent in the background.
  const mail = async () => {
    await new Promise((r) => setTimeout(r, 20));
    return sent;
  };
  return { app, post, mail, store };
}

const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  return list.map((c: string) => c.split(';')[0]).join('; ');
};

describe('auth: email verification', () => {
  const body = { email: 'Ana@Example.test', password: 'correct horse 1', name: '  Ana \n Lee ' };

  it('sign-up creates no session and mails a code; the code verifies and signs in', async () => {
    const { post, mail } = await setup();
    const up = await post('/sign-up/email', body);
    expect(up.statusCode).toBe(200);
    expect(up.json().token).toBeNull();
    expect(cookieOf(up)).not.toContain('session_token');
    expect(up.json().user.name).toBe('Ana Lee');

    const sent = await mail();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('ana@example.test');
    expect(sent[0]!.text).toContain(DEV_OTP);

    const signIn = await post('/sign-in/email', body);
    expect(signIn.statusCode).toBe(403);
    expect(signIn.json().code).toBe('EMAIL_NOT_VERIFIED');

    const bad = await post('/email-otp/verify-email', { email: body.email, otp: '000000' });
    expect(bad.statusCode).toBe(400);

    const ok = await post('/email-otp/verify-email', { email: body.email, otp: DEV_OTP });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user.emailVerified).toBe(true);
    expect(cookieOf(ok)).toContain('session_token');

    const again = await post('/sign-in/email', body);
    expect(again.statusCode).toBe(200);
  });

  it('a wrong password never sends a code, even for an unverified account', async () => {
    const { post, mail } = await setup();
    await post('/sign-up/email', body);
    (await mail()).length = 0;
    const res = await post('/sign-in/email', { ...body, password: 'wrong password' });
    expect(res.statusCode).toBe(401);
    expect(await mail()).toHaveLength(0);
  });

  it('signing up with a taken email looks the same and notifies the owner', async () => {
    const { post, mail } = await setup();
    await post('/sign-up/email', body);
    await post('/email-otp/verify-email', { email: body.email, otp: DEV_OTP });
    (await mail()).length = 0;
    const dup = await post('/sign-up/email', { ...body, password: 'another pass 2' });
    expect(dup.statusCode).toBe(200);
    expect(dup.json().token).toBeNull();
    const sent = await mail();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/tried to create/);
  });

  it('signing up again before verifying sends a fresh code that works', async () => {
    const { post, mail, store } = await setup();
    await post('/sign-up/email', body);
    // The first code expired (or was used up) before the person came back.
    store.verification!.length = 0;
    (await mail()).length = 0;

    const again = await post('/sign-up/email', body);
    expect(again.statusCode).toBe(200);
    expect(again.json().token).toBeNull();
    const sent = await mail();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain(DEV_OTP);

    const ok = await post('/email-otp/verify-email', { email: body.email, otp: DEV_OTP });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user.emailVerified).toBe(true);
  });

  it('resets a password with a mailed code and ends the old sessions', async () => {
    const { post, mail, store } = await setup();
    await post('/sign-up/email', body);
    await post('/email-otp/verify-email', { email: body.email, otp: DEV_OTP });
    expect(store.session).toHaveLength(1);
    (await mail()).length = 0;

    const req = await post('/email-otp/request-password-reset', { email: body.email });
    expect(req.statusCode).toBe(200);
    expect((await mail())[0]!.subject).toContain(DEV_OTP);

    const reset = await post('/email-otp/reset-password', {
      email: body.email,
      otp: DEV_OTP,
      password: 'brand new pass 3',
    });
    expect(reset.statusCode).toBe(200);
    expect(store.session).toHaveLength(0);
    expect((await post('/sign-in/email', body)).statusCode).toBe(401);
    expect(
      (await post('/sign-in/email', { ...body, password: 'brand new pass 3' })).statusCode,
    ).toBe(200);
  });

  it('passwordless OTP sign-in is not offered', async () => {
    const { post } = await setup();
    const res = await post('/sign-in/email-otp', { email: body.email, otp: DEV_OTP });
    expect(res.statusCode).toBe(404);
  });
});

describe('auth helpers', () => {
  it('cleans display names', () => {
    expect(cleanName('  a\u0000b \t c  ')).toBe('ab c');
    expect(cleanName('x'.repeat(200))).toHaveLength(NAME_MAX);
  });

  it('production refuses to start without Resend', () => {
    expect(() =>
      createMailer({ NODE_ENV: 'production', RESEND_API_KEY: undefined, MAIL_FROM: 'a@b.co' }),
    ).toThrow(/RESEND_API_KEY/);
    expect(() =>
      createMailer({ NODE_ENV: 'development', MAIL_FROM: 'a@b.co' }, () => {}),
    ).not.toThrow();
  });

  it('production uses Resend when a key is set', () => {
    expect(() =>
      createMailer({
        NODE_ENV: 'production',
        RESEND_API_KEY: 're_test',
        MAIL_FROM: 'Charting <onboarding@resend.dev>',
      }),
    ).not.toThrow();
  });
});

describe('mailLimiter', () => {
  it('caps the codes sent to one address, whoever asks', () => {
    let t = 0;
    const may = mailLimiter(() => t);
    const sent = Array.from({ length: 10 }, () => may('A@b.co')).filter(Boolean);
    expect(sent).toHaveLength(8);
    expect(may(' a@B.co ')).toBe(false);
    expect(may('other@b.co')).toBe(true);
    t = 3_600_000;
    expect(may('a@b.co')).toBe(true);
  });
});
