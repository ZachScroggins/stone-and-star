import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { cookies } from 'next/headers';

import { getDb, schema } from '@/lib/db';
import { GUEST_COOKIE, hashGuestToken, isWellFormedGuestToken } from '@/lib/guest';

/**
 * Opens an invite link: stores the pass in an httpOnly cookie and goes to Giza.
 * A pass is single use: the first browser to open it keeps it (opening it again in
 * that browser is fine). The token never reaches client JavaScript; the database
 * holds only its hash.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Relative redirects keep the host the visitor used (127.0.0.1 vs localhost), so
  // the cookie set here is sent on the next page.
  const redirect = (location: string) => new Response(null, { status: 303, headers: { location } });
  const refuse = (reason: 'invalid' | 'used') => redirect(`/giza?guest=${reason}`);
  if (!isWellFormedGuestToken(token)) return refuse('invalid');

  const jar = await cookies();
  const live = and(
    eq(schema.guestInvites.tokenHash, hashGuestToken(token)),
    isNull(schema.guestInvites.revokedAt),
    gt(schema.guestInvites.expiresAt, sql`now()`)
  );
  const db = getDb();
  let [pass] = await db
    .update(schema.guestInvites)
    .set({ redeemedAt: sql`now()` })
    .where(and(live, isNull(schema.guestInvites.redeemedAt)))
    .returning({ expiresAt: schema.guestInvites.expiresAt });

  if (!pass) {
    if (jar.get(GUEST_COOKIE)?.value !== token) {
      const [exists] = await db
        .select({ id: schema.guestInvites.id })
        .from(schema.guestInvites)
        .where(live)
        .limit(1);
      return refuse(exists ? 'used' : 'invalid');
    }
    [pass] = await db
      .select({ expiresAt: schema.guestInvites.expiresAt })
      .from(schema.guestInvites)
      .where(live)
      .limit(1);
    if (!pass) return refuse('invalid');
  }

  jar.set(GUEST_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: pass.expiresAt,
  });
  return redirect('/giza');
}
