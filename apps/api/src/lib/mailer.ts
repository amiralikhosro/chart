/**
 * Outgoing account email (verification codes, password resets).
 *
 * Development and tests print mail to the API log and every code is DEV_OTP, so no inbox is
 * needed. Production has no provider yet: `createMailer` refuses to start there, so a deploy
 * can never fall back to the fixed code or silently drop verification mail. Adding a provider
 * (Resend, SES, Postmark, SMTP...) means one `Mailer` implementation chosen here from env.
 */
import type { Env } from '../env';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** The one verification code outside production. */
export const DEV_OTP = '123456';

export type OtpPurpose = 'sign-in' | 'email-verification' | 'forget-password' | 'change-email';

export function createMailer(
  env: Pick<Env, 'NODE_ENV'>,
  log: (line: string) => void = console.log,
): Mailer {
  if (env.NODE_ENV === 'production') {
    throw new Error(
      'No email provider is configured: account email (verification codes, password resets) ' +
        'cannot be sent in production. Add a Mailer in apps/api/src/lib/mailer.ts.',
    );
  }
  return {
    send(mail) {
      log(`[mail] to=${mail.to} subject="${mail.subject}"\n${mail.text}`);
      return Promise.resolve();
    },
  };
}

const PRODUCT = 'Charting';

export function otpMail(to: string, otp: string, purpose: OtpPurpose, minutes: number): Mail {
  const action =
    purpose === 'forget-password'
      ? 'reset your password'
      : purpose === 'change-email'
        ? 'confirm your new email address'
        : purpose === 'sign-in'
          ? 'sign in'
          : 'verify your email address';
  return {
    to,
    subject: `${otp} is your ${PRODUCT} code`,
    text:
      `Use this code to ${action}:\n\n    ${otp}\n\n` +
      `It expires in ${minutes} minutes. If you didn't ask for it, you can ignore this email.`,
  };
}

/** Sent instead of an error when someone signs up with an email that already has an account. */
export function existingAccountMail(to: string): Mail {
  return {
    to,
    subject: `Someone tried to create a ${PRODUCT} account with your email`,
    text:
      'An account already exists for this email address, so no new account was created.\n\n' +
      'If this was you, sign in instead, or use "Forgot password?" to reset your password. ' +
      "If it wasn't you, no action is needed.",
  };
}
