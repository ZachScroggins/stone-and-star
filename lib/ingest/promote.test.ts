import { describe, expect, it } from 'vitest';

import { fromBce } from '@/lib/years';

import {
  checkApproval,
  passageContext,
  planPromotion,
  promotedSiteSlug,
  type PromotionContext,
  type PromotionPlan,
  type ReviewCandidate,
  type ReviewSnapshot,
  slugSuffix,
  slugWords,
} from './promote';
import { verifyQuote } from './verify';

// SYNTHETIC FIXTURES. The passage, slugs, ids and payloads below are invented to
// exercise approval checks and the promotion mapping. Nothing here is a real
// monument, value, date, claim or source, and none of it touches a database.

const TEXT = `SYNTHETIC TEST PASSAGE (not a real source).
The synthetic tower rose “481 feet” when it was finished.
Its builders worked there from 2000 BCE to 1990 BCE.
Dr. Example argues that the tower was aligned to a synthetic star.
Most reviewers regard the alignment idea as a minority view.`;

const SOURCE_ID = '00000000-0000-4000-8000-00000000000a';
const snapshot: ReviewSnapshot & { sourceId: string } = {
  text: TEXT,
  sourceSlug: 'synthetic-source',
  sourceId: SOURCE_ID,
};

const context: PromotionContext = {
  sites: new Map([['synthetic-site', 'site-uuid']]),
  structures: new Map([['synthetic-tower', 'tower-uuid']]),
  claims: new Map([
    ['synthetic-alignment', { id: 'claim-uuid', reception: 'unassessed', basis: 'hypothesis' }],
  ]),
};

const CANDIDATE_ID = 'abcdef12-3456-4789-8abc-def012345678';

function candidate(
  kind: ReviewCandidate['kind'],
  payload: unknown,
  quote: string,
  over: Partial<ReviewCandidate> = {}
): ReviewCandidate {
  const v = verifyQuote(quote, TEXT);
  return {
    id: CANDIDATE_ID,
    kind,
    status: 'pending',
    payload,
    quote,
    locator: { kind: 'page', value: '1' },
    passageVerified: v.verified,
    charStart: v.verified ? v.charStart : null,
    charEnd: v.verified ? v.charEnd : null,
    validationErrors: [],
    ...over,
  };
}

const measurementPayload = {
  structureSlug: 'synthetic-tower',
  property: 'height',
  condition: 'as_built',
  value: 146.6088,
  stated: { value: 481, unit: 'ft' },
};
// The model's copy uses straight quotes; the snapshot has curly ones.
const measurementQuote = 'The synthetic tower rose "481 feet" when it was finished.';

const eventPayload = {
  siteSlug: 'synthetic-site',
  structureSlug: 'synthetic-tower',
  title: 'Synthetic tower built',
  start: fromBce(2000),
  end: fromBce(1990),
  precision: 'decade',
  stated: { start: { year: 2000, era: 'BCE' }, end: { year: 1990, era: 'BCE' } },
};
const eventQuote = 'Its builders worked there from 2000 BCE to 1990 BCE.';

const claimPayload = {
  siteSlug: 'synthetic-site',
  structureSlug: 'synthetic-tower',
  statement: 'The synthetic tower was aligned to a synthetic star.',
  basis: 'hypothesis',
  attributedTo: ['Dr. Example'],
};
const claimQuote = 'Dr. Example argues that the tower was aligned to a synthetic star.';

const labelPayload = {
  claimSlug: 'synthetic-alignment',
  reception: 'minority',
  basis: 'hypothesis',
};
const labelQuote = 'Most reviewers regard the alignment idea as a minority view.';

function ids() {
  let n = 0;
  return () => `id-${++n}`;
}

function approve(c: ReviewCandidate, reception?: 'debated' | 'minority'): PromotionPlan {
  const check = checkApproval(c, snapshot);
  if (!check.ok) throw new Error(check.errors.join('; '));
  const result = planPromotion({
    candidateId: c.id,
    candidate: check.candidate,
    span: check.span,
    snapshot,
    context,
    reviewerId: 'synthetic-reviewer',
    reception,
    newId: ids(),
  });
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.plan;
}

describe('checkApproval', () => {
  it('accepts a pending, verified, valid candidate and re-finds its span', () => {
    const c = candidate('measurement', measurementPayload, measurementQuote);
    const check = checkApproval(c, snapshot);
    expect(check.ok).toBe(true);
    if (check.ok) {
      expect(TEXT.slice(check.span.start, check.span.end)).toBe(
        'The synthetic tower rose “481 feet” when it was finished.'
      );
    }
  });

  it('refuses an unverified passage', () => {
    const c = candidate('measurement', measurementPayload, 'The tower rose 500 feet in this text.');
    expect(c.passageVerified).toBe(false);
    const check = checkApproval(c, snapshot);
    expect(check).toEqual({ ok: false, errors: ['The passage was not found in the snapshot.'] });
  });

  it('refuses a passage that no longer verifies, or verifies elsewhere', () => {
    const c = candidate('measurement', measurementPayload, measurementQuote);
    const edited = { ...snapshot, text: TEXT.replace('481', '418') };
    expect(checkApproval(c, edited)).toMatchObject({
      ok: false,
      errors: ['The passage no longer verifies against the snapshot.'],
    });
    const moved = { ...c, charStart: (c.charStart ?? 0) + 1 };
    expect(checkApproval(moved, snapshot)).toMatchObject({
      ok: false,
      errors: ['The passage verifies at a different span than the one stored.'],
    });
  });

  it('refuses a payload that fails its contract, or a missing payload', () => {
    const bad = candidate('measurement', { ...measurementPayload, value: -1 }, measurementQuote);
    const check = checkApproval(bad, snapshot);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.errors[0]).toMatch(/^Payload value:/);

    const none = candidate('event', null, eventQuote);
    expect(checkApproval(none, snapshot)).toEqual({ ok: false, errors: ['Has no payload.'] });

    // A payload of the wrong kind fails the kind's contract.
    const wrongKind = candidate('label', measurementPayload, labelQuote);
    expect(checkApproval(wrongKind, snapshot).ok).toBe(false);
  });

  it('refuses validation errors, a reviewed candidate, a bad locator, an unregistered source', () => {
    const c = candidate('event', eventPayload, eventQuote);
    expect(checkApproval({ ...c, validationErrors: ['x'] }, snapshot)).toMatchObject({
      ok: false,
      errors: ['Has 1 validation error(s) from extraction.'],
    });
    expect(checkApproval({ ...c, status: 'rejected' }, snapshot)).toMatchObject({
      ok: false,
      errors: ['Already rejected.'],
    });
    expect(
      checkApproval({ ...c, locator: { kind: 'timestamp', value: 'soon' } }, snapshot)
    ).toMatchObject({ ok: false, errors: ['Locator is not valid.'] });
    expect(checkApproval(c, { ...snapshot, sourceId: null })).toMatchObject({
      ok: false,
      errors: ['Source "synthetic-source" is not registered in sources yet.'],
    });
  });
});

describe('planPromotion', () => {
  it('writes verified evidence with the snapshot’s own characters and span', () => {
    const plan = approve(candidate('measurement', measurementPayload, measurementQuote));
    const start = TEXT.indexOf('The synthetic tower rose');
    expect(plan.evidence).toEqual({
      id: 'id-1',
      slug: 'synthetic-source-abcdef12',
      sourceId: SOURCE_ID,
      text: 'The synthetic tower rose “481 feet” when it was finished.',
      locator: 'p. 1',
      charStart: start,
      charEnd: start + 'The synthetic tower rose “481 feet” when it was finished.'.length,
      passageVerified: true,
    });
    expect(plan.promoted).toEqual({
      recordId: 'id-2',
      slug: 'synthetic-tower-height-as-built-abcdef12',
      evidenceId: 'id-1',
    });
  });

  it('maps a measurement to a new, non-preferred row citing the evidence', () => {
    const plan = approve(candidate('measurement', measurementPayload, measurementQuote));
    expect(plan.record).toEqual({
      kind: 'measurement',
      row: {
        id: 'id-2',
        slug: 'synthetic-tower-height-as-built-abcdef12',
        unverified: false,
        evidenceIds: ['synthetic-source-abcdef12'],
        structureId: 'tower-uuid',
        property: 'height',
        condition: 'as_built',
        value: 146.6088,
        uncertainty: null,
        method: null,
        preferred: false,
      },
    });
  });

  it('keeps a conflicting measurement as a second assertion, never preferred', () => {
    // compare.ts flags conflicts; promotion still inserts and never touches the other row.
    const conflict = { ...measurementPayload, value: 150, uncertainty: 0.5, method: 'synthetic' };
    const plan = approve(candidate('measurement', conflict, measurementQuote));
    expect(plan.record.kind).toBe('measurement');
    if (plan.record.kind === 'measurement') {
      expect(plan.record.row).toMatchObject({
        value: 150,
        uncertainty: 0.5,
        method: 'synthetic',
        preferred: false,
      });
    }
  });

  it('maps an event to a row with astronomical years, the passage and a source link', () => {
    const plan = approve(candidate('event', eventPayload, eventQuote));
    expect(plan.record).toEqual({
      kind: 'event',
      row: {
        id: 'id-2',
        slug: 'synthetic-tower-built-abcdef12',
        unverified: false,
        evidenceIds: ['synthetic-source-abcdef12'],
        siteId: 'site-uuid',
        structureId: 'tower-uuid',
        title: 'Synthetic tower built',
        startYear: -1999,
        endYear: -1989,
        precision: 'decade',
        passage: eventQuote,
        alternatives: [],
      },
      source: { eventId: 'id-2', sourceId: SOURCE_ID },
    });
  });

  it('maps a claim to a row, a source link and a first label the reviewer set', () => {
    const plan = approve(candidate('claim', claimPayload, claimQuote), 'debated');
    expect(plan.record).toEqual({
      kind: 'claim',
      row: {
        id: 'id-2',
        slug: 'the-synthetic-tower-was-aligned-to-abcdef12',
        unverified: false,
        evidenceIds: ['synthetic-source-abcdef12'],
        siteId: 'site-uuid',
        structureId: 'tower-uuid',
        statement: claimPayload.statement,
        reception: 'debated',
        basis: 'hypothesis',
        heldBy: 'Dr. Example',
      },
      source: { claimId: 'id-2', sourceId: SOURCE_ID },
      label: {
        claimId: 'id-2',
        reception: 'debated',
        basis: 'hypothesis',
        previousReception: null,
        previousBasis: null,
        evidenceId: null,
        setBy: 'synthetic-reviewer',
        candidateId: CANDIDATE_ID,
        note: 'Set by the reviewer when the claim was promoted; no cited basis yet.',
      },
    });
  });

  it('refuses a claim without a reviewer-chosen reception', () => {
    const c = candidate('claim', claimPayload, claimQuote);
    const check = checkApproval(c, snapshot);
    if (!check.ok) throw new Error('expected ok');
    const result = planPromotion({
      candidateId: c.id,
      candidate: check.candidate,
      span: check.span,
      snapshot,
      context,
      reviewerId: 'r',
      newId: ids(),
    });
    expect(result).toEqual({ ok: false, errors: ['Choose a reception for a new claim.'] });
  });

  it('maps a label to a history row citing the evidence, with the labels it replaces', () => {
    const plan = approve(candidate('label', labelPayload, labelQuote));
    expect(plan.record).toEqual({
      kind: 'label',
      claimId: 'claim-uuid',
      labels: { reception: 'minority', basis: 'hypothesis' },
      row: {
        id: 'id-2',
        claimId: 'claim-uuid',
        reception: 'minority',
        basis: 'hypothesis',
        previousReception: 'unassessed',
        previousBasis: 'hypothesis',
        evidenceId: 'id-1',
        setBy: 'synthetic-reviewer',
        candidateId: CANDIDATE_ID,
      },
    });
    expect(plan.promoted.slug).toBe('synthetic-alignment');
  });

  it('refuses slugs that are not in the public tables', () => {
    const c = candidate(
      'measurement',
      { ...measurementPayload, structureSlug: 'missing-tower' },
      measurementQuote
    );
    const check = checkApproval(c, snapshot);
    if (!check.ok) throw new Error('expected ok');
    const result = planPromotion({
      candidateId: c.id,
      candidate: check.candidate,
      span: check.span,
      snapshot,
      context,
      reviewerId: 'r',
      newId: ids(),
    });
    expect(result).toEqual({
      ok: false,
      errors: ['Structure "missing-tower" is not in the public tables.'],
    });

    const label = candidate('label', { ...labelPayload, claimSlug: 'missing-claim' }, labelQuote);
    const labelCheck = checkApproval(label, snapshot);
    if (!labelCheck.ok) throw new Error('expected ok');
    expect(
      planPromotion({
        candidateId: label.id,
        candidate: labelCheck.candidate,
        span: labelCheck.span,
        snapshot,
        context,
        reviewerId: 'r',
        newId: ids(),
      })
    ).toEqual({ ok: false, errors: ['Claim "missing-claim" is not in the public tables.'] });
  });
});

describe('helpers', () => {
  it('builds slug words and suffixes', () => {
    expect(slugWords('Khéops’s “Great” Tower — built 2,000 BCE', 4)).toBe('kheops-s-great-tower');
    expect(slugWords('The tower’s top')).toBe('the-tower-s-top');
    expect(slugWords("The tower's top")).toBe('the-tower-top');
    expect(slugWords('!!!')).toBe('');
    expect(slugSuffix('ABCDEF12-3456-4789')).toBe('abcdef12');
  });

  it('names the site whose cache a promotion changes', () => {
    const c = candidate('event', eventPayload, eventQuote);
    const check = checkApproval(c, snapshot);
    if (!check.ok) throw new Error('expected ok');
    expect(promotedSiteSlug(check.candidate, 'run-site')).toBe('synthetic-site');
    const m = checkApproval(
      candidate('measurement', measurementPayload, measurementQuote),
      snapshot
    );
    if (!m.ok) throw new Error('expected ok');
    expect(promotedSiteSlug(m.candidate, 'run-site')).toBe('run-site');
  });

  it('shows a passage in its context, cut at whole words', () => {
    const start = TEXT.indexOf('Its builders');
    const end = start + eventQuote.length;
    const ctx = passageContext(TEXT, start, end, 30);
    expect(ctx.match).toBe(eventQuote);
    expect(ctx.before.startsWith(' ')).toBe(false);
    expect(ctx.before.endsWith('finished.\n')).toBe(true);
    expect(ctx.after.startsWith('\nDr.')).toBe(true);
    expect(ctx.clippedStart).toBe(true);
    expect(ctx.clippedEnd).toBe(true);
    const all = passageContext(TEXT, start, end, 10_000);
    expect(all.before + all.match + all.after).toBe(TEXT);
    expect(all.clippedStart || all.clippedEnd).toBe(false);
  });
});
