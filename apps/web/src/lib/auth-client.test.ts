import { describe, expect, it } from 'vitest';
import { authErrorText } from './auth-client';

describe('authErrorText', () => {
  it('maps known codes and rate limits to plain sentences', () => {
    expect(authErrorText({ code: 'INVALID_EMAIL_OR_PASSWORD', status: 401 })).toBe(
      'Wrong email or password.',
    );
    expect(authErrorText({ code: 'INVALID_OTP', status: 400 })).toMatch(/code isn't right/);
    expect(authErrorText({ status: 429 })).toMatch(/Too many attempts/);
  });

  it('falls back to the server message, then to a generic one', () => {
    expect(authErrorText({ code: 'X', message: 'Odd thing' })).toBe('Odd thing');
    expect(authErrorText({ status: 502 })).toMatch(/our side/);
    expect(authErrorText({})).toMatch(/Something went wrong/);
  });
});
