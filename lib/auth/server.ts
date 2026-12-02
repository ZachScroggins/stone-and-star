import 'server-only';

import { createNeonAuth } from '@neon/auth/next/server';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';

import { isAdminId } from './admin';

// Neon Auth (Managed Better Auth). Users and sessions live in the `neon_auth`
// schema; the app keeps its own bans, guest passes and usage in its own tables.

function requireEnv(name: 'NEON_AUTH_BASE_URL' | 'NEON_AUTH_COOKIE_SECRET') {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Run \`vercel env pull .env.local\`.`);
  }
  return value;
}

export const auth = createNeonAuth({
  baseUrl: requireEnv('NEON_AUTH_BASE_URL'),
  cookies: { secret: requireEnv('NEON_AUTH_COOKIE_SECRET') },
});

/** The signed-in user, or null. Reads cookies, so callers render dynamically. */
export async function getCurrentUser() {
  const { data: session } = await auth.getSession();
  return session?.user ?? null;
}

/** The signed-in user when they are listed in ADMIN_USER_IDS, else null. */
export async function getAdminUser() {
  const user = await getCurrentUser();
  return user && isAdminId(user.id) ? user : null;
}

/**
 * The admin user, or a 404 for everyone else (signed out or not listed), so admin
 * routes don't reveal that they exist. Call it in every admin page, route handler
 * and server action; proxy.ts is only the first line.
 */
export async function requireAdmin() {
  // Request time only: during a prerender this stops here, instead of Neon Auth
  // catching (and logging) the prerender's rejected cookies() call.
  await connection();
  const user = await getAdminUser();
  if (!user) notFound();
  return user;
}
