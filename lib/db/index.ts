import 'server-only';

import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';

import * as schema from './schema';

/**
 * The app database (Neon over HTTP: no pool to manage in serverless functions).
 * In local development `.env.development.local` points this at a Neon dev branch.
 */
function connect() {
  const url = process.env.NEON_DATABASE_URL;
  if (!url) throw new Error('NEON_DATABASE_URL is not set. Run `vercel env pull .env.local`.');
  // `no-store`: Next's fetch cache would otherwise keep neon-http's POST /sql responses
  // (even across builds and deploys), serving stale rows under a fresh 'use cache'
  // entry. Caching belongs to the 'use cache' scopes that call this (lib/data/neon.ts).
  return drizzle({ client: neon(url, { fetchOptions: { cache: 'no-store' } }), schema });
}

let db: ReturnType<typeof connect> | undefined;

export function getDb() {
  db ??= connect();
  return db;
}

export { schema };
