import { cookies } from 'next/headers';

import { getGuestPass, guestSpend, remaining } from '@/lib/access';
import { GUEST_COOKIE } from '@/lib/guest';

/** Whether this browser holds an active guest pass, and what is left of it. */
export async function GET() {
  const pass = await getGuestPass();
  if (!pass) return Response.json({ active: false });
  const left = remaining(pass, await guestSpend(pass.id));
  return Response.json({
    active: true,
    label: pass.label,
    expiresAt: pass.expiresAt.toISOString(),
    remainingRequests: left.requests,
    remainingTokens: left.tokens,
  });
}

/** Leaves the guest pass on this browser (the pass itself stays valid). */
export async function DELETE() {
  (await cookies()).delete(GUEST_COOKIE);
  return new Response(null, { status: 204 });
}
