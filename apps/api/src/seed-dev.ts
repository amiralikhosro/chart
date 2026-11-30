/** Creates the local dev account from DEV_USER_EMAIL / DEV_USER_PASSWORD, verified (idempotent). */
import { eq } from 'drizzle-orm';
import { createDb } from './db/client';
import { user } from './db/schema';
import { loadEnv } from './env';
import { createAuth } from './lib/auth';

const env = loadEnv();
const email = process.env.DEV_USER_EMAIL;
const password = process.env.DEV_USER_PASSWORD;
if (env.NODE_ENV === 'production' || !email || !password) {
  console.error('seed:dev needs DEV_USER_EMAIL/DEV_USER_PASSWORD and a non-production NODE_ENV');
  process.exit(1);
}
const { sql, db } = createDb(env.DATABASE_URL);
try {
  await createAuth(db, env).api.signUpEmail({ body: { email, password, name: 'Dev User' } });
  // The dev account skips email verification.
  await db.update(user).set({ emailVerified: true }).where(eq(user.email, email.toLowerCase()));
  console.log(`ready: ${email} (verified)`);
} catch (e) {
  console.log(`${email}: ${(e as Error).message}`);
} finally {
  await sql.end();
}
