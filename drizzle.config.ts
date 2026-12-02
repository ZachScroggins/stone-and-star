import { defineConfig } from 'drizzle-kit';

// Migrations for the app's own tables. `neon_auth` belongs to Neon Auth and is
// never touched. Run against a dev branch while the schema churns; production gets
// the generated SQL files (drizzle/), applied by the owner.
// `generate` needs no database; `migrate` reads the unpooled URL (npm run db:migrate
// loads .env.development.local, the dev branch).
const url = process.env.NEON_DATABASE_URL_UNPOOLED ?? process.env.NEON_DATABASE_URL ?? '';

export default defineConfig({
  schema: './lib/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url },
  schemaFilter: ['public'],
});
