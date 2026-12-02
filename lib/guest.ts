import { createHash, randomBytes } from 'node:crypto';

// Guest passes: invite links that let someone use the guide without signing in or
// bringing a key, on the owner's key, within a request and token budget. The link
// carries a random token; the database stores only its SHA-256 hash.

export const GUEST_COOKIE = 'ss_guest';

/** 32 random bytes, base64url: the secret part of an invite link. */
export function generateGuestToken() {
  return randomBytes(32).toString('base64url');
}

export function hashGuestToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

/** Tokens are exactly 43 base64url characters; anything else is rejected unhashed. */
export function isWellFormedGuestToken(token: string) {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}
