import { describe, expect, it, vi } from 'vitest';

import { type ReviewDeps, runReview } from './review-action';

// SYNTHETIC: ids and notes are invented; the database calls are stubs.

const CANDIDATE = '11111111-2222-4333-8444-555555555555';
const NOW = new Date('2026-01-01T00:00:00Z');

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
}

class NotFound extends Error {}

function deps(over: Partial<ReviewDeps> = {}) {
  return {
    requireAdmin: vi.fn(async () => ({ id: 'synthetic-admin' })),
    approve: vi.fn(async () => ({
      ok: true as const,
      status: 'approved' as const,
      slug: 'synthetic-slug',
      siteSlug: 'synthetic-site',
    })),
    reject: vi.fn(async () => ({ ok: true as const, status: 'rejected' as const })),
    revalidate: vi.fn(),
    now: () => NOW,
    log: vi.fn(),
    ...over,
  } satisfies ReviewDeps;
}

describe('runReview', () => {
  it('refuses non-admins before touching anything', async () => {
    const d = deps({
      requireAdmin: vi.fn(async () => {
        throw new NotFound();
      }),
    });
    await expect(
      runReview(form({ candidateId: CANDIDATE, intent: 'approve' }), d)
    ).rejects.toBeInstanceOf(NotFound);
    expect(d.approve).not.toHaveBeenCalled();
    expect(d.reject).not.toHaveBeenCalled();
    expect(d.revalidate).not.toHaveBeenCalled();
  });

  it('approves with the reviewer, a trimmed note and the chosen reception, then revalidates', async () => {
    const d = deps();
    const state = await runReview(
      form({
        candidateId: CANDIDATE,
        intent: 'approve',
        note: '  checked p. 1  ',
        reception: 'debated',
      }),
      d
    );
    expect(d.approve).toHaveBeenCalledWith({
      candidateId: CANDIDATE,
      reviewerId: 'synthetic-admin',
      note: 'checked p. 1',
      now: NOW,
      reception: 'debated',
    });
    expect(d.revalidate).toHaveBeenCalledWith('synthetic-site');
    expect(state).toEqual({
      status: 'done',
      outcome: 'approved',
      message: 'Approved and published as synthetic-slug.',
    });
  });

  it('rejects with a null note when blank, without revalidating content', async () => {
    const d = deps();
    const state = await runReview(
      form({ candidateId: CANDIDATE, intent: 'reject', note: '   ', reception: '' }),
      d
    );
    expect(d.reject).toHaveBeenCalledWith({
      candidateId: CANDIDATE,
      reviewerId: 'synthetic-admin',
      note: null,
      now: NOW,
    });
    expect(d.revalidate).not.toHaveBeenCalled();
    expect(state).toEqual({ status: 'done', outcome: 'rejected', message: 'Rejected.' });
  });

  it('returns refusals from approval without revalidating', async () => {
    const d = deps({
      approve: vi.fn(async () => ({
        ok: false as const,
        errors: ['The passage was not found in the snapshot.'],
      })),
    });
    const state = await runReview(form({ candidateId: CANDIDATE, intent: 'approve' }), d);
    expect(state).toEqual({
      status: 'error',
      errors: ['The passage was not found in the snapshot.'],
    });
    expect(d.revalidate).not.toHaveBeenCalled();
  });

  it('rejects malformed input', async () => {
    const d = deps();
    const bad: Record<string, string>[] = [
      { candidateId: 'not-a-uuid', intent: 'approve' },
      { candidateId: CANDIDATE, intent: 'publish' },
      { candidateId: CANDIDATE, intent: 'approve', reception: 'refuted' },
      { candidateId: CANDIDATE, intent: 'reject', note: 'x'.repeat(2001) },
    ];
    for (const fields of bad) {
      const state = await runReview(form(fields), d);
      expect(state.status).toBe('error');
    }
    expect(d.approve).not.toHaveBeenCalled();
    expect(d.reject).not.toHaveBeenCalled();
  });

  it('turns a database error into a plain message and logs it', async () => {
    const d = deps({
      approve: vi.fn(async () => {
        throw new Error('check constraint violated');
      }),
    });
    const state = await runReview(form({ candidateId: CANDIDATE, intent: 'approve' }), d);
    expect(state).toEqual({
      status: 'error',
      errors: ['The database refused the change. Nothing was saved; check the server log.'],
    });
    expect(d.log).toHaveBeenCalledOnce();
    expect(d.revalidate).not.toHaveBeenCalled();
  });
});
