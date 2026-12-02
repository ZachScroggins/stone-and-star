import { NextResponse } from 'next/server';

import { getAdminUser } from '@/lib/auth/server';

// Owner-only admin routes. Browsing is public, so this proxy matches /admin only.
// With Cache Components a page streams its static shell (status 200) before any
// request-time check inside it runs, so a notFound() in the page can't set the
// status; this check runs first and answers 404 to everyone who isn't listed in
// ADMIN_USER_IDS. It is the first line only: every admin page, route handler and
// server action checks again with requireAdmin() (a matcher change must not open them).

export async function proxy() {
  const admin = await getAdminUser().catch(() => null);
  if (admin) return NextResponse.next();
  return new NextResponse('Not found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export const config = {
  matcher: ['/admin', '/admin/:path*'],
};
