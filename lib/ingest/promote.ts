import { type Candidate, formatLocator, Locator, PAYLOAD_SCHEMAS } from '@/lib/contracts/ingestion';
import type * as t from '@/lib/db/schema';
import type { Basis, CandidateKind, CandidateStatus, Reception } from '@/lib/vocab';

import { verifyQuote } from './verify';

// Promotion: what an approved candidate becomes in the public tables (planning
// handoff, section 8, rules 2 to 4). Pure: no database, no clock, no random ids (the
// caller passes them), so every mapping is unit-tested. lib/ingest/review-db.ts
// runs the plan in one transaction with the candidate's status update.
//
// Every promotion writes one evidence row (the passage, verified again here against
// the snapshot, with its span) and one record citing it:
//
// - measurement: a new `measurements` row. Never overwrites: a duplicate or a
//   conflicting value is a second assertion from another source, and it is never
//   `preferred` (the preferred value stays as it was; choosing one is a separate,
//   human decision).
// - event: a new `timeline_events` row plus its `timeline_event_sources` link.
// - claim: a new `claims` row plus its `claim_sources` link and a first
//   `claim_labels` row. Reception is a label a person sets (section 5), so the
//   reviewer chooses it at approval; that label has no cited basis yet.
// - label: a `claim_labels` row citing the evidence, and the claim's current labels
//   updated to match. The claim's own provenance doesn't change.
//
// Records are `unverified: false` only because they now cite verified evidence.

/** A candidate row as the reviewer sees it (the columns approval depends on). */
export interface ReviewCandidate {
  id: string;
  kind: CandidateKind;
  status: CandidateStatus;
  payload: unknown;
  quote: string;
  locator: unknown;
  passageVerified: boolean;
  charStart: number | null;
  charEnd: number | null;
  validationErrors: string[];
}

/** The snapshot the candidate's run extracted from. */
export interface ReviewSnapshot {
  text: string;
  sourceSlug: string;
  /** Null until the source is registered in `sources`. */
  sourceId: string | null;
}

export type ApprovalCheck =
  | { ok: true; candidate: Candidate; span: { start: number; end: number } }
  | { ok: false; errors: string[] };

/**
 * Whether a candidate may be approved: still pending, no validation errors, a payload
 * that parses against its kind's contract, a valid locator, and a quote that verifies
 * again against the snapshot at the span stored when it was extracted.
 */
export function checkApproval(c: ReviewCandidate, snapshot: ReviewSnapshot): ApprovalCheck {
  const errors: string[] = [];
  if (c.status !== 'pending') errors.push(`Already ${c.status}.`);
  if (c.validationErrors.length > 0) {
    errors.push(`Has ${c.validationErrors.length} validation error(s) from extraction.`);
  }
  const payload = c.payload === null ? null : PAYLOAD_SCHEMAS[c.kind].safeParse(c.payload);
  if (!payload) errors.push('Has no payload.');
  else if (!payload.success) {
    errors.push(
      ...payload.error.issues.map((i) => `Payload ${i.path.join('.') || '(root)'}: ${i.message}`)
    );
  }
  const locator = Locator.safeParse(c.locator);
  if (!locator.success) errors.push('Locator is not valid.');

  let span: { start: number; end: number } | null = null;
  if (!c.passageVerified || c.charStart === null || c.charEnd === null) {
    errors.push('The passage was not found in the snapshot.');
  } else {
    const again = verifyQuote(c.quote, snapshot.text);
    if (!again.verified) errors.push('The passage no longer verifies against the snapshot.');
    else if (again.charStart !== c.charStart || again.charEnd !== c.charEnd) {
      errors.push('The passage verifies at a different span than the one stored.');
    } else span = { start: again.charStart, end: again.charEnd };
  }
  if (snapshot.sourceId === null) {
    errors.push(`Source "${snapshot.sourceSlug}" is not registered in sources yet.`);
  }

  if (errors.length > 0 || !payload?.success || !locator.success || !span) {
    return { ok: false, errors };
  }
  const candidate = {
    kind: c.kind,
    payload: payload.data,
    quote: c.quote,
    locator: locator.data,
  } as Candidate;
  return { ok: true, candidate, span };
}

/** Lookups promotion needs from the public tables. */
export interface PromotionContext {
  /** Site slug to id. */
  sites: ReadonlyMap<string, string>;
  /** Structure slug to id (the run's site). */
  structures: ReadonlyMap<string, string>;
  /** Claim slug to its id and current labels (for label candidates). */
  claims: ReadonlyMap<string, { id: string; reception: Reception; basis: Basis }>;
}

export interface PromotionInput {
  candidateId: string;
  candidate: Candidate;
  span: { start: number; end: number };
  snapshot: ReviewSnapshot & { sourceId: string };
  context: PromotionContext;
  reviewerId: string;
  /** Required for a claim candidate: the reception the reviewer sets. */
  reception?: Reception;
  /** Fresh uuids, called in order: evidence first, then the record. */
  newId: () => string;
}

type Insert<T extends { $inferInsert: unknown }> = T['$inferInsert'];

export type PromotionRecord =
  | { kind: 'measurement'; row: Insert<typeof t.measurements> }
  | {
      kind: 'event';
      row: Insert<typeof t.timelineEvents>;
      source: Insert<typeof t.timelineEventSources>;
    }
  | {
      kind: 'claim';
      row: Insert<typeof t.claims>;
      source: Insert<typeof t.claimSources>;
      label: Insert<typeof t.claimLabels>;
    }
  | {
      kind: 'label';
      claimId: string;
      labels: { reception: Reception; basis: Basis };
      row: Insert<typeof t.claimLabels>;
    };

export interface PromotionPlan {
  evidence: Insert<typeof t.evidence>;
  record: PromotionRecord;
  /** What the candidate row stores once promoted. */
  promoted: { recordId: string; slug: string; evidenceId: string };
}

export type PromotionResult = { ok: true; plan: PromotionPlan } | { ok: false; errors: string[] };

const MAX_SLUG_WORDS = 6;

/** Kebab-case words for a slug: ASCII letters and digits only, at most `maxWords`. */
export function slugWords(text: string, maxWords = MAX_SLUG_WORDS): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/'s\b/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, maxWords)
    .join('-');
}

/** A short, stable suffix from the candidate's uuid, so slugs never collide. */
export const slugSuffix = (candidateId: string) =>
  candidateId
    .replace(/[^0-9a-f]/gi, '')
    .slice(0, 8)
    .toLowerCase();

const join = (...parts: string[]) => parts.filter(Boolean).join('-');

/** The rows an approved candidate becomes. */
export function planPromotion(input: PromotionInput): PromotionResult {
  const { candidate, snapshot, context, span, candidateId, reviewerId } = input;
  const suffix = slugSuffix(candidateId);
  const errors: string[] = [];

  const structureId = (slug: string | null) => {
    if (slug === null) return null;
    const id = context.structures.get(slug);
    if (!id) errors.push(`Structure "${slug}" is not in the public tables.`);
    return id ?? null;
  };
  const siteId = (slug: string) => {
    const id = context.sites.get(slug);
    if (!id) errors.push(`Site "${slug}" is not in the public tables.`);
    return id ?? '';
  };

  const evidenceId = input.newId();
  const evidenceSlug = join(snapshot.sourceSlug, suffix);
  const evidence: Insert<typeof t.evidence> = {
    id: evidenceId,
    slug: evidenceSlug,
    sourceId: snapshot.sourceId,
    // The snapshot's own characters, not the model's copy (verification normalizes
    // quote marks, dashes and whitespace).
    text: snapshot.text.slice(span.start, span.end),
    locator: formatLocator(candidate.locator),
    charStart: span.start,
    charEnd: span.end,
    passageVerified: true,
  };
  const recordId = input.newId();
  const provenance = { id: recordId, unverified: false, evidenceIds: [evidenceSlug] };

  let record: PromotionRecord;
  let slug: string;
  switch (candidate.kind) {
    case 'measurement': {
      const p = candidate.payload;
      slug = join(p.structureSlug, p.property, p.condition.replaceAll('_', '-'), suffix);
      record = {
        kind: 'measurement',
        row: {
          ...provenance,
          slug,
          structureId: structureId(p.structureSlug) ?? '',
          property: p.property,
          condition: p.condition,
          value: p.value,
          uncertainty: p.uncertainty ?? null,
          method: p.method ?? null,
          preferred: false,
        },
      };
      break;
    }
    case 'event': {
      const p = candidate.payload;
      slug = join(slugWords(p.title) || 'event', suffix);
      record = {
        kind: 'event',
        row: {
          ...provenance,
          slug,
          siteId: siteId(p.siteSlug),
          structureId: structureId(p.structureSlug),
          title: p.title,
          startYear: p.start,
          endYear: p.end,
          precision: p.precision,
          passage: evidence.text,
          alternatives: [],
        },
        source: { eventId: recordId, sourceId: snapshot.sourceId },
      };
      break;
    }
    case 'claim': {
      const p = candidate.payload;
      slug = join(slugWords(p.statement) || 'claim', suffix);
      if (!input.reception) errors.push('Choose a reception for a new claim.');
      const reception = input.reception ?? 'unassessed';
      record = {
        kind: 'claim',
        row: {
          ...provenance,
          slug,
          siteId: siteId(p.siteSlug),
          structureId: structureId(p.structureSlug),
          statement: p.statement,
          reception,
          basis: p.basis,
          // Names as the passage gives them, until a reviewer links proponent records.
          heldBy: p.attributedTo.length > 0 ? p.attributedTo.join(', ') : null,
        },
        source: { claimId: recordId, sourceId: snapshot.sourceId },
        label: {
          claimId: recordId,
          reception,
          basis: p.basis,
          previousReception: null,
          previousBasis: null,
          evidenceId: null,
          setBy: reviewerId,
          candidateId,
          note: 'Set by the reviewer when the claim was promoted; no cited basis yet.',
        },
      };
      break;
    }
    case 'label': {
      const p = candidate.payload;
      const claim = context.claims.get(p.claimSlug);
      if (!claim) errors.push(`Claim "${p.claimSlug}" is not in the public tables.`);
      slug = p.claimSlug;
      record = {
        kind: 'label',
        claimId: claim?.id ?? '',
        labels: { reception: p.reception, basis: p.basis },
        row: {
          id: recordId,
          claimId: claim?.id ?? '',
          reception: p.reception,
          basis: p.basis,
          previousReception: claim?.reception ?? null,
          previousBasis: claim?.basis ?? null,
          evidenceId,
          setBy: reviewerId,
          candidateId,
        },
      };
      break;
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, plan: { evidence, record, promoted: { recordId, slug, evidenceId } } };
}

/** The site whose cached content a promotion changes. */
export function promotedSiteSlug(candidate: Candidate, runSiteSlug: string): string {
  return candidate.kind === 'event' || candidate.kind === 'claim'
    ? candidate.payload.siteSlug
    : runSiteSlug;
}

/** A passage in its surrounding snapshot text, for the reviewer. */
export interface PassageContext {
  before: string;
  match: string;
  after: string;
  /** True when text was cut before `before` or after `after`. */
  clippedStart: boolean;
  clippedEnd: boolean;
}

/**
 * The span with up to `radius` characters either side, cut at whitespace so words
 * stay whole. Span offsets are JS string offsets into `text`.
 */
export function passageContext(
  text: string,
  start: number,
  end: number,
  radius = 320
): PassageContext {
  let from = Math.max(0, start - radius);
  let to = Math.min(text.length, end + radius);
  if (from > 0) {
    const space = text.indexOf(' ', from);
    if (space !== -1 && space < start) from = space + 1;
  }
  if (to < text.length) {
    const space = text.lastIndexOf(' ', to);
    if (space > end) to = space;
  }
  return {
    before: text.slice(from, start),
    match: text.slice(start, end),
    after: text.slice(end, to),
    clippedStart: from > 0,
    clippedEnd: to < text.length,
  };
}
