import 'server-only';

import { neon, Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { drizzle as drizzlePool } from 'drizzle-orm/neon-serverless';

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

const poolDb = (pool: Pool) => drizzlePool({ client: pool, schema });
export type PoolDb = ReturnType<typeof poolDb>;

/**
 * Run `fn` with a Pool-backed database for interactive transactions (neon-http has
 * none). Opens a pool for this call only and always closes it, so nothing outlives
 * the request.
 */
export async function withPoolDb<T>(fn: (db: PoolDb) => Promise<T>): Promise<T> {
  const url = process.env.NEON_DATABASE_URL_UNPOOLED ?? process.env.NEON_DATABASE_URL;
  if (!url) throw new Error('NEON_DATABASE_URL is not set. Run `vercel env pull .env.local`.');
  const pool = new Pool({ connectionString: url });
  try {
    return await fn(poolDb(pool));
  } finally {
    await pool.end();
  }
}
