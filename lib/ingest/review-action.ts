import { z } from 'zod';

import { RECEPTION, type Reception } from '@/lib/vocab';

import type { ReviewInput, ReviewResult } from './review-db';

// The review server action's logic, with its effects passed in so it can be unit-
// tested (app/admin/review/actions.ts wires the real ones). Order matters: the admin
// check runs before the form is even parsed, and a refused approval writes nothing.

export const REVIEW_NOTE_MAX = 2000;

const blankToUndefined = (v: unknown) => (v === '' || v === null ? undefined : v);

export const ReviewFormData = z.object({
  candidateId: z.uuid(),
  intent: z.enum(['approve', 'reject']),
  note: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .max(REVIEW_NOTE_MAX, `Keep the note under ${REVIEW_NOTE_MAX} characters.`)
      .optional()
  ),
  reception: z.preprocess(blankToUndefined, z.enum(RECEPTION).optional()),
});

export type ReviewState =
  | { status: 'idle' }
  | { status: 'done'; outcome: 'approved' | 'rejected'; message: string }
  | { status: 'error'; errors: string[] };

export interface ReviewDeps {
  /** Resolves to the admin user, or throws (notFound) for everyone else. */
  requireAdmin: () => Promise<{ id: string }>;
  approve: (input: ReviewInput & { reception?: Reception }) => Promise<ReviewResult>;
  reject: (input: ReviewInput) => Promise<ReviewResult>;
  /** Called after a promotion, with the site whose content changed. */
  revalidate: (siteSlug: string) => void;
  now: () => Date;
  log?: (message: string, error: unknown) => void;
}

export async function runReview(formData: FormData, deps: ReviewDeps): Promise<ReviewState> {
  const admin = await deps.requireAdmin();

  const parsed = ReviewFormData.safeParse({
    candidateId: formData.get('candidateId'),
    intent: formData.get('intent'),
    note: formData.get('note'),
    reception: formData.get('reception'),
  });
  if (!parsed.success) {
    return { status: 'error', errors: parsed.error.issues.map((i) => i.message) };
  }
  const { candidateId, intent, note, reception } = parsed.data;
  const input: ReviewInput = {
    candidateId,
    reviewerId: admin.id,
    note: note || null,
    now: deps.now(),
  };

  let result: ReviewResult;
  try {
    result =
      intent === 'approve' ? await deps.approve({ ...input, reception }) : await deps.reject(input);
  } catch (error) {
    (deps.log ?? console.error)(`Review ${intent} failed for ${candidateId}`, error);
    return {
      status: 'error',
      errors: ['The database refused the change. Nothing was saved; check the server log.'],
    };
  }
  if (!result.ok) return { status: 'error', errors: result.errors };

  if (result.status === 'approved' && result.siteSlug) deps.revalidate(result.siteSlug);
  return {
    status: 'done',
    outcome: result.status,
    message:
      result.status === 'approved' ? `Approved and published as ${result.slug}.` : 'Rejected.',
  };
}
