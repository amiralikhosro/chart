import { createAuthClient } from 'better-auth/react';
import { emailOTPClient } from 'better-auth/client/plugins';
import { API_URL } from './config';

/** Better Auth client. Web (:3000) and API (:4000) are same-site, so the session cookie flows. */
export const authClient = createAuthClient({
  baseURL: API_URL,
  fetchOptions: { credentials: 'include' },
  plugins: [emailOTPClient()],
});

/** Outside production the API accepts this code for every verification and reset. */
export const DEV_OTP = process.env.NODE_ENV === 'production' ? null : '123456';

export interface AuthError {
  code?: string | undefined;
  message?: string | undefined;
  status?: number | undefined;
}

/** A sentence a person can act on, for a Better Auth error. */
export function authErrorText(e: AuthError): string {
  if (e.status === 429) return 'Too many attempts. Wait a minute and try again.';
  switch (e.code) {
    case 'INVALID_EMAIL_OR_PASSWORD':
      return 'Wrong email or password.';
    case 'INVALID_EMAIL':
      return 'Enter a valid email address.';
    case 'PASSWORD_TOO_SHORT':
      return 'Use at least 8 characters for your password.';
    case 'PASSWORD_TOO_LONG':
      return 'Use at most 128 characters for your password.';
    case 'INVALID_OTP':
      return "That code isn't right. Check the email and try again.";
    case 'OTP_EXPIRED':
      return 'That code has expired. Send a new one.';
    case 'TOO_MANY_ATTEMPTS':
      return 'Too many wrong codes. Send a new one.';
    case 'USER_NOT_FOUND':
      return 'No account uses that email.';
    default:
      if (e.status !== undefined && e.status >= 500)
        return 'Something went wrong on our side. Try again.';
      return e.message || 'Something went wrong. Try again.';
  }
}
