/**
 * Applies the app's Drizzle migrations when the API image starts. Uses drizzle-orm's migrator (a
 * runtime dependency of the API) and the same history table as `drizzle-kit migrate`.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 1, onnotice: () => {} });
try {
  await migrate(drizzle(sql), { migrationsFolder: './drizzle' });
  console.log('[api] migrations are up to date');
} finally {
  await sql.end();
}
