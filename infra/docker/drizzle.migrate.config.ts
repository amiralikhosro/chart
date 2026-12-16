import { defineConfig } from 'drizzle-kit';

/** Migrate-only config for the API image (no schema generate). */
export default defineConfig({
  dialect: 'postgresql',
  // Unused by `migrate`; required by the config type.
  schema: './drizzle',
  out: './drizzle',
  schemaFilter: ['public'],
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
});
