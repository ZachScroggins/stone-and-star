// Owner-only admin access (the review queue). ADMIN_USER_IDS is a comma-separated
// list of Neon Auth user ids, read on the server at request time. An unset or empty
// list means nobody is an admin. Pure helpers here; the session check lives in
// lib/auth/server.ts (requireAdmin) and proxy.ts.

/** The admin user ids in an ADMIN_USER_IDS value (trimmed, blanks dropped). */
export function parseAdminIds(value: string | undefined): Set<string> {
  return new Set(
    (value ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  );
}

/** True when `userId` is listed in `adminIds` (default: ADMIN_USER_IDS). */
export function isAdminId(
  userId: string | null | undefined,
  adminIds: string | undefined = process.env.ADMIN_USER_IDS
): boolean {
  if (!userId) return false;
  return parseAdminIds(adminIds).has(userId);
}
