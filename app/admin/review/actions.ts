'use server';

import { randomUUID } from 'node:crypto';

import { revalidateTag } from 'next/cache';

import { requireAdmin } from '@/lib/auth/server';
import { CONTENT_TAG, siteContentTag } from '@/lib/data/neon';
import { withPoolDb } from '@/lib/db';
import { type ReviewState, runReview } from '@/lib/ingest/review-action';
import { approveCandidate, rejectCandidate } from '@/lib/ingest/review-db';

/**
 * Approve (and promote) or reject one candidate. Owner only: requireAdmin() 404s
 * everyone else before the form is read. Approval runs in a Pool transaction; after a
 * promotion the content cache is marked stale (the `max` profile serves the old
 * content while the new one renders).
 */
export async function reviewCandidate(_prev: ReviewState, formData: FormData) {
  return runReview(formData, {
    requireAdmin,
    approve: (input) =>
      withPoolDb((db) => approveCandidate(db, { ...input, newId: () => randomUUID() })),
    reject: (input) => withPoolDb((db) => rejectCandidate(db, input)),
    revalidate: (siteSlug) => {
      revalidateTag(CONTENT_TAG, 'max');
      revalidateTag(siteContentTag(siteSlug), 'max');
    },
    now: () => new Date(),
  });
}
