import { and, asc, eq, inArray } from 'drizzle-orm';

import { type Finding, formatLocator, Locator } from '@/lib/contracts/ingestion';
import type { ContentDb } from '@/lib/data/neon-core';
import * as t from '@/lib/db/schema';
import type { Basis, CandidateKind, Reception } from '@/lib/vocab';

import {
  checkApproval,
  type PassageContext,
  passageContext,
  planPromotion,
  promotedSiteSlug,
  type ReviewCandidate,
} from './promote';

// The review queue against the database: list pending candidates, approve (and
// promote) or reject one. No `server-only` and no Next APIs, so scripts can run it
// (like lib/data/neon-core.ts); app/admin/review/actions.ts adds the admin check and
// cache revalidation. Approval needs an interactive transaction, so pass a Pool-
// backed database (drizzle-orm/neon-serverless), not neon-http.

export interface QueueItem {
  id: string;
  kind: CandidateKind;
  position: number;
  payload: unknown;
  quote: string;
  locatorLabel: string;
  passageVerified: boolean;
  quoteOccurrences: number;
  findings: Finding[];
  validationErrors: string[];
  /** The quote inside its surrounding snapshot text; null when it wasn't found. */
  context: PassageContext | null;
  /** Why approval would be refused right now (empty when it can be approved). */
  blockers: string[];
  model: string;
  promptVersion: string;
  createdAt: Date;
}

export interface QueueGroup {
  snapshotId: string;
  sourceSlug: string;
  /** The registered source's title, when there is one. */
  sourceTitle: string | null;
  url: string | null;
  note: string | null;
  retrievedAt: Date;
  contentHash: string;
  items: QueueItem[];
}

const toReviewCandidate = (c: typeof t.extractionCandidates.$inferSelect): ReviewCandidate => ({
  id: c.id,
  kind: c.kind as CandidateKind,
  status: c.status as ReviewCandidate['status'],
  payload: c.payload,
  quote: c.quote,
  locator: c.locator,
  passageVerified: c.passageVerified,
  charStart: c.charStart,
  charEnd: c.charEnd,
  validationErrors: c.validationErrors,
});

/** Pending candidates grouped by the snapshot (source) they came from, oldest first. */
export async function listReviewQueue(db: ContentDb): Promise<QueueGroup[]> {
  const rows = await db
    .select({
      candidate: t.extractionCandidates,
      model: t.ingestionRuns.model,
      promptVersion: t.ingestionRuns.promptVersion,
      snapshot: t.sourceSnapshots,
      sourceId: t.sources.id,
      sourceTitle: t.sources.title,
    })
    .from(t.extractionCandidates)
    .innerJoin(t.ingestionRuns, eq(t.ingestionRuns.id, t.extractionCandidates.runId))
    .innerJoin(t.sourceSnapshots, eq(t.sourceSnapshots.id, t.ingestionRuns.snapshotId))
    .leftJoin(t.sources, eq(t.sources.slug, t.sourceSnapshots.sourceSlug))
    .where(eq(t.extractionCandidates.status, 'pending'))
    .orderBy(
      asc(t.sourceSnapshots.createdAt),
      asc(t.ingestionRuns.startedAt),
      asc(t.extractionCandidates.position)
    );

  const groups = new Map<string, QueueGroup>();
  for (const row of rows) {
    const s = row.snapshot;
    let group = groups.get(s.id);
    if (!group) {
      group = {
        snapshotId: s.id,
        sourceSlug: s.sourceSlug,
        sourceTitle: row.sourceTitle,
        url: s.url,
        note: s.note,
        retrievedAt: s.retrievedAt,
        contentHash: s.contentHash,
        items: [],
      };
      groups.set(s.id, group);
    }
    const c = row.candidate;
    const locator = Locator.safeParse(c.locator);
    const check = checkApproval(toReviewCandidate(c), {
      text: s.text,
      sourceSlug: s.sourceSlug,
      sourceId: s.sourceId ?? row.sourceId,
    });
    group.items.push({
      id: c.id,
      kind: c.kind as CandidateKind,
      position: c.position,
      payload: c.payload,
      quote: c.quote,
      locatorLabel: locator.success ? formatLocator(locator.data) : JSON.stringify(c.locator),
      passageVerified: c.passageVerified,
      quoteOccurrences: c.quoteOccurrences,
      findings: c.findings,
      validationErrors: c.validationErrors,
      context:
        c.passageVerified && c.charStart !== null && c.charEnd !== null
          ? passageContext(s.text, c.charStart, c.charEnd)
          : null,
      blockers: check.ok ? [] : check.errors,
      model: row.model,
      promptVersion: row.promptVersion,
      createdAt: c.createdAt,
    });
  }
  return [...groups.values()];
}

export interface ReviewInput {
  candidateId: string;
  reviewerId: string;
  note: string | null;
  now: Date;
}

export type ReviewResult =
  | { ok: true; status: 'approved' | 'rejected'; slug?: string; siteSlug?: string }
  | { ok: false; errors: string[] };

/**
 * Approve a pending candidate and promote it, atomically: the evidence row, the
 * record (and its links), and the candidate's status, reviewer and promoted ids all
 * commit together or not at all. The candidate row is locked while this runs, so two
 * reviewers can't promote it twice.
 */
export async function approveCandidate(
  db: ContentDb,
  input: ReviewInput & { reception?: Reception; newId: () => string }
): Promise<ReviewResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        candidate: t.extractionCandidates,
        siteSlug: t.ingestionRuns.siteSlug,
        snapshot: t.sourceSnapshots,
      })
      .from(t.extractionCandidates)
      .innerJoin(t.ingestionRuns, eq(t.ingestionRuns.id, t.extractionCandidates.runId))
      .innerJoin(t.sourceSnapshots, eq(t.sourceSnapshots.id, t.ingestionRuns.snapshotId))
      .where(eq(t.extractionCandidates.id, input.candidateId))
      .for('update', { of: t.extractionCandidates });
    if (!row) return { ok: false, errors: ['Candidate not found.'] };

    // A source registered after the run: link the snapshot to it now.
    let sourceId = row.snapshot.sourceId;
    if (sourceId === null) {
      const [source] = await tx
        .select({ id: t.sources.id })
        .from(t.sources)
        .where(eq(t.sources.slug, row.snapshot.sourceSlug));
      sourceId = source?.id ?? null;
    }
    const snapshot = { text: row.snapshot.text, sourceSlug: row.snapshot.sourceSlug, sourceId };
    const check = checkApproval(toReviewCandidate(row.candidate), snapshot);
    if (!check.ok) return check;
    if (sourceId === null) return { ok: false, errors: ['Source is not registered.'] };

    const { candidate } = check;
    const structureSlugs =
      candidate.kind === 'label' || candidate.payload.structureSlug === null
        ? []
        : [candidate.payload.structureSlug];
    const claimSlugs = candidate.kind === 'label' ? [candidate.payload.claimSlug] : [];
    const [sites, structures, claims] = await Promise.all([
      tx.select({ slug: t.sites.slug, id: t.sites.id }).from(t.sites),
      structureSlugs.length === 0
        ? []
        : tx
            .select({ slug: t.structures.slug, id: t.structures.id })
            .from(t.structures)
            .where(inArray(t.structures.slug, structureSlugs)),
      claimSlugs.length === 0
        ? []
        : tx
            .select({
              slug: t.claims.slug,
              id: t.claims.id,
              reception: t.claims.reception,
              basis: t.claims.basis,
            })
            .from(t.claims)
            .where(inArray(t.claims.slug, claimSlugs)),
    ]);

    const planned = planPromotion({
      candidateId: row.candidate.id,
      candidate,
      span: check.span,
      snapshot: { ...snapshot, sourceId },
      context: {
        sites: new Map(sites.map((s) => [s.slug, s.id])),
        structures: new Map(structures.map((s) => [s.slug, s.id])),
        claims: new Map(
          claims.map((c) => [
            c.slug,
            { id: c.id, reception: c.reception as Reception, basis: c.basis as Basis },
          ])
        ),
      },
      reviewerId: input.reviewerId,
      reception: input.reception,
      newId: input.newId,
    });
    if (!planned.ok) return planned;
    const { evidence, record, promoted } = planned.plan;

    if (row.snapshot.sourceId === null) {
      await tx
        .update(t.sourceSnapshots)
        .set({ sourceId })
        .where(eq(t.sourceSnapshots.id, row.snapshot.id));
    }
    await tx.insert(t.evidence).values(evidence);
    switch (record.kind) {
      case 'measurement':
        await tx.insert(t.measurements).values(record.row);
        break;
      case 'event':
        await tx.insert(t.timelineEvents).values(record.row);
        await tx.insert(t.timelineEventSources).values(record.source);
        break;
      case 'claim':
        await tx.insert(t.claims).values(record.row);
        await tx.insert(t.claimSources).values(record.source);
        await tx.insert(t.claimLabels).values(record.label);
        break;
      case 'label':
        await tx.insert(t.claimLabels).values(record.row);
        await tx
          .update(t.claims)
          .set({ ...record.labels, updatedAt: input.now })
          .where(eq(t.claims.id, record.claimId));
        break;
    }
    const updated = await tx
      .update(t.extractionCandidates)
      .set({
        status: 'approved',
        reviewedBy: input.reviewerId,
        reviewedAt: input.now,
        reviewerNotes: input.note,
        promotedRecordId: promoted.recordId,
        promotedSlug: promoted.slug,
        promotedEvidenceId: promoted.evidenceId,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(t.extractionCandidates.id, row.candidate.id),
          eq(t.extractionCandidates.status, 'pending')
        )
      )
      .returning({ id: t.extractionCandidates.id });
    // Unreachable while the row is locked; throwing rolls the inserts back regardless.
    if (updated.length !== 1) throw new Error('Candidate changed during approval.');

    return {
      ok: true,
      status: 'approved',
      slug: promoted.slug,
      siteSlug: promotedSiteSlug(candidate, row.siteSlug),
    };
  });
}

/** Reject a pending candidate. Nothing reaches the public tables. */
export async function rejectCandidate(db: ContentDb, input: ReviewInput): Promise<ReviewResult> {
  const updated = await db
    .update(t.extractionCandidates)
    .set({
      status: 'rejected',
      reviewedBy: input.reviewerId,
      reviewedAt: input.now,
      reviewerNotes: input.note,
      updatedAt: input.now,
    })
    .where(
      and(
        eq(t.extractionCandidates.id, input.candidateId),
        eq(t.extractionCandidates.status, 'pending')
      )
    )
    .returning({ id: t.extractionCandidates.id });
  if (updated.length === 1) return { ok: true, status: 'rejected' };
  const [current] = await db
    .select({ status: t.extractionCandidates.status })
    .from(t.extractionCandidates)
    .where(eq(t.extractionCandidates.id, input.candidateId));
  return { ok: false, errors: [current ? `Already ${current.status}.` : 'Candidate not found.'] };
}
