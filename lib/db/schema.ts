import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { z } from 'zod';

import type { PatternTerm } from '@/lib/contracts/coincidence';
import type {
  CandidatePayload,
  ExtractedItem,
  Finding,
  Locator,
  RunConfig,
  RunStats,
} from '@/lib/contracts/ingestion';
import type { AlternativeDating } from '@/lib/contracts/timeline';
import {
  ALIGNMENT_KINDS,
  ANCHOR_KINDS,
  BASIS,
  CANDIDATE_KINDS,
  CANDIDATE_STATUSES,
  DATE_PRECISIONS,
  INGEST_PROVIDERS,
  KEY_SOURCES,
  MEASUREMENT_CONDITIONS,
  MERIDIAN_SIDES,
  MODEL_ROLES,
  PROPONENT_KINDS,
  RECEPTION,
  SITE_THEMES,
  SOURCE_TYPES,
  TARGET_KINDS,
  USAGE_KINDS,
  VIEW_SIDES,
} from '@/lib/vocab';

// App tables (planning handoff, section 8). Closed vocabularies are text plus CHECK
// constraints from vocab.ts, never Postgres enums. `user_id` is plain text with no
// foreign key into `neon_auth`; guests are `guest:<invite id>`. Migrations are
// additive once data matters.

/** `col IN ('a', 'b')` for a CHECK constraint. Values come from vocab.ts, never input. */
const oneOf = (column: string, values: readonly string[]) =>
  sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`);

/** Short-lived guest passes for interviewers and reviewers, on the owner's key. */
export const guestInvites = pgTable(
  'guest_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** SHA-256 of the token; the token itself is shown once and never stored. */
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Single use: the first redemption binds the pass to that browser. */
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** Guide questions allowed. */
    budgetRequests: integer('budget_requests').notNull(),
    /** Input + output tokens allowed, across chat and guard calls. */
    budgetTokens: integer('budget_tokens').notNull(),
  },
  (t) => [
    check('guest_invites_budgets_positive', sql`${t.budgetRequests} > 0 AND ${t.budgetTokens} > 0`),
  ]
);

/**
 * One row per model call (chat, guard, ingest). Inserted when the call starts, so
 * concurrent requests count against limits; tokens are filled in when it ends.
 */
export const usageEvents = pgTable(
  'usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    userId: text('user_id').notNull(),
    guestInviteId: uuid('guest_invite_id').references(() => guestInvites.id),
    requestId: text('request_id').notNull(),
    kind: text('kind').notNull(),
    keySource: text('key_source').notNull(),
    role: text('role').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
  },
  (t) => [
    index('usage_events_user_created_idx').on(t.userId, t.createdAt),
    index('usage_events_guest_idx').on(t.guestInviteId),
    check('usage_events_kind_check', oneOf('kind', USAGE_KINDS)),
    check('usage_events_key_source_check', oneOf('key_source', KEY_SOURCES)),
    check('usage_events_role_check', oneOf('role', MODEL_ROLES)),
  ]
);

/** App-owned bans, so swapping auth providers is a code change. */
export const userBans = pgTable('user_bans', {
  userId: text('user_id').primaryKey(),
  reason: text('reason').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** Null: permanent. */
  expiresAt: timestamp('expires_at', { withTimezone: true }),
});

export const TOOL_CALL_STATUSES = ['ok', 'error'] as const;

/** Every guide tool call: what was asked, a summary of what came back, and how long it took. */
export const toolCalls = pgTable(
  'tool_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    requestId: text('request_id').notNull(),
    userId: text('user_id').notNull(),
    tool: text('tool').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    input: jsonb('input').notNull(),
    outputSummary: text('output_summary').notNull(),
    status: text('status').notNull(),
    latencyMs: integer('latency_ms').notNull(),
  },
  (t) => [
    index('tool_calls_request_idx').on(t.requestId),
    check('tool_calls_status_check', oneOf('status', TOOL_CALL_STATUSES)),
  ]
);

// ---------------------------------------------------------------------------
// Content tables (milestone 6): everything SiteData serves. The Zod contracts in
// lib/contracts/ stay the source of truth for shapes; lib/data/neon-core.ts parses
// every row back through them. Public tables hold only approved data (placeholder
// records keep `unverified = true`). Public IDs are slugs, internal IDs uuids, and
// foreign keys point at uuids. `position` keeps the authored order. Computed values
// (ratios, sky positions, whether an alignment holds) are never stored.

const SLUG_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';

/** Columns every content record shares: identity, order and provenance. */
const contentColumns = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  /** Authored order within its list (lists sort by it, then by slug). */
  position: integer('position').notNull().default(0),
  /** Placeholder data is `true` and needs no evidence; verified data must cite some. */
  unverified: boolean('unverified').notNull().default(true),
  note: text('note'),
  /** Evidence slugs (`evidence.slug`). Postgres can't key an array; the seed checks them. */
  evidenceIds: text('evidence_ids')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Slug format, and the contracts' rule that a verified record cites evidence. */
const contentChecks = (
  name: string,
  t: { slug: AnyPgColumn; unverified: AnyPgColumn; evidenceIds: AnyPgColumn }
) => [
  check(`${name}_slug_format`, sql`${t.slug} ~ ${sql.raw(`'${SLUG_PATTERN}'`)}`),
  check(
    `${name}_evidence_when_verified`,
    sql`${t.unverified} OR cardinality(${t.evidenceIds}) > 0`
  ),
];

/** Open vocabulary of measurement properties (contracts: MEASUREMENT_PROPERTIES). */
export const measurementProperties = pgTable(
  'measurement_properties',
  {
    key: text('key').primaryKey(),
    label: text('label').notNull(),
    /** Canonical unit: values in `measurements` are always in this unit. */
    unit: text('unit').notNull(),
  },
  (t) => [
    check('measurement_properties_key_format', sql`${t.key} ~ ${sql.raw(`'${SLUG_PATTERN}'`)}`),
  ]
);

export const sites = pgTable(
  'sites',
  {
    ...contentColumns(),
    name: text('name').notNull(),
    region: text('region').notNull(),
    lat: doublePrecision('lat').notNull(),
    lon: doublePrecision('lon').notNull(),
    /** Metres above mean sea level. */
    elevationM: doublePrecision('elevation_m'),
    summary: text('summary').notNull(),
    theme: text('theme').notNull(),
  },
  (t) => [
    ...contentChecks('sites', t),
    check('sites_theme_check', oneOf('theme', SITE_THEMES)),
    check(
      'sites_coordinates_range',
      sql`${t.lat} BETWEEN -90 AND 90 AND ${t.lon} BETWEEN -180 AND 180`
    ),
  ]
);

/** Measurable things within a site. Measurements belong to structures, never to sites. */
export const structures = pgTable(
  'structures',
  {
    ...contentColumns(),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id),
    parentId: uuid('parent_id').references((): AnyPgColumn => structures.id),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    summary: text('summary'),
  },
  (t) => [...contentChecks('structures', t), index('structures_site_idx').on(t.siteId)]
);

/** Named geographic points. Overlays and models attach to these, never to mesh vertices. */
export const anchors = pgTable(
  'anchors',
  {
    ...contentColumns(),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id),
    structureId: uuid('structure_id').references(() => structures.id),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    lat: doublePrecision('lat').notNull(),
    lon: doublePrecision('lon').notNull(),
    elevationM: doublePrecision('elevation_m'),
  },
  (t) => [
    ...contentChecks('anchors', t),
    index('anchors_site_idx').on(t.siteId),
    check('anchors_kind_check', oneOf('kind', ANCHOR_KINDS)),
    check(
      'anchors_coordinates_range',
      sql`${t.lat} BETWEEN -90 AND 90 AND ${t.lon} BETWEEN -180 AND 180`
    ),
  ]
);

/** A document or episode. */
export const sources = pgTable(
  'sources',
  {
    ...contentColumns(),
    title: text('title').notNull(),
    authors: text('authors')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    publisher: text('publisher'),
    url: text('url'),
    /** Publication year (astronomical integer). */
    year: integer('year'),
    type: text('type').notNull(),
    // Filled by the ingestion pipeline; not part of the Source contract yet.
    license: text('license'),
    retrievedAt: timestamp('retrieved_at', { withTimezone: true }),
    /** SHA-256 of the stored source text or snapshot that passages are verified against. */
    contentHash: text('content_hash'),
    snapshotUrl: text('snapshot_url'),
  },
  (t) => [...contentChecks('sources', t), check('sources_type_check', oneOf('type', SOURCE_TYPES))]
);

/** A verbatim passage or timestamped quote within a source (contract: Evidence). */
export const evidence = pgTable(
  'evidence',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => sources.id),
    text: text('text').notNull(),
    /** Page, section, table or timestamp. */
    locator: text('locator').notNull(),
    charStart: integer('char_start'),
    charEnd: integer('char_end'),
    /** Set by code that finds `text` verbatim in the stored source, never by hand. */
    passageVerified: boolean('passage_verified').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('evidence_source_idx').on(t.sourceId),
    check('evidence_slug_format', sql`${t.slug} ~ ${sql.raw(`'${SLUG_PATTERN}'`)}`),
    check(
      'evidence_char_span',
      sql`(${t.charStart} IS NULL AND ${t.charEnd} IS NULL) OR (${t.charStart} >= 0 AND ${t.charEnd} > ${t.charStart})`
    ),
  ]
);

/** Assertions from sources, not facts on a row: conflicting values coexist. */
export const measurements = pgTable(
  'measurements',
  {
    ...contentColumns(),
    structureId: uuid('structure_id')
      .notNull()
      .references(() => structures.id),
    property: text('property')
      .notNull()
      .references(() => measurementProperties.key),
    condition: text('condition').notNull(),
    /** In the property's canonical unit. */
    value: doublePrecision('value').notNull(),
    uncertainty: doublePrecision('uncertainty'),
    method: text('method'),
    preferred: boolean('preferred').notNull().default(false),
  },
  (t) => [
    ...contentChecks('measurements', t),
    index('measurements_structure_idx').on(t.structureId),
    check('measurements_condition_check', oneOf('condition', MEASUREMENT_CONDITIONS)),
    check('measurements_value_positive', sql`${t.value} > 0`),
    check('measurements_uncertainty_nonnegative', sql`${t.uncertainty} >= 0`),
    // At most one preferred value per structure, property and condition.
    uniqueIndex('measurements_preferred_unique')
      .on(t.structureId, t.property, t.condition)
      .where(sql`${t.preferred}`),
  ]
);

/** Constants for comparisons, so every ratio states which definition it used. */
export const referenceQuantities = pgTable(
  'reference_quantities',
  {
    ...contentColumns(),
    name: text('name').notNull(),
    /** Metres. */
    value: doublePrecision('value').notNull(),
    definition: text('definition').notNull(),
  },
  (t) => [
    ...contentChecks('reference_quantities', t),
    check('reference_quantities_value_positive', sql`${t.value} > 0`),
  ]
);

export const timelineEvents = pgTable(
  'timeline_events',
  {
    ...contentColumns(),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id),
    structureId: uuid('structure_id').references(() => structures.id),
    title: text('title').notNull(),
    /** Astronomical years (1 BCE = 0). */
    startYear: integer('start_year').notNull(),
    endYear: integer('end_year').notNull(),
    precision: text('precision').notNull(),
    passage: text('passage'),
    /** Other datings (contract: AlternativeDating[]); validated by Zod on write and read. */
    alternatives: jsonb('alternatives')
      .$type<z.input<typeof AlternativeDating>[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
  },
  (t) => [
    ...contentChecks('timeline_events', t),
    index('timeline_events_site_idx').on(t.siteId),
    check('timeline_events_range', sql`${t.endYear} >= ${t.startYear}`),
    check('timeline_events_precision_check', oneOf('precision', DATE_PRECISIONS)),
    check('timeline_events_alternatives_array', sql`jsonb_typeof(${t.alternatives}) = 'array'`),
  ]
);

/** A contested question with mainstream and alternative answers. */
export const questions = pgTable(
  'questions',
  {
    ...contentColumns(),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id),
    title: text('title').notNull(),
    agreements: text('agreements')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    differences: text('differences')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    whatWouldSettleIt: text('what_would_settle_it')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t) => [...contentChecks('questions', t), index('questions_site_idx').on(t.siteId)]
);

/** People and institutions who argue claims, modelled individually. */
export const proponents = pgTable(
  'proponents',
  {
    ...contentColumns(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    description: text('description').notNull(),
  },
  (t) => [
    ...contentChecks('proponents', t),
    check('proponents_kind_check', oneOf('kind', PROPONENT_KINDS)),
  ]
);

/** A proposition with its current two labels (label history arrives with claim_labels). */
export const claims = pgTable(
  'claims',
  {
    ...contentColumns(),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id),
    structureId: uuid('structure_id').references(() => structures.id),
    questionId: uuid('question_id').references(() => questions.id),
    side: text('side'),
    statement: text('statement').notNull(),
    reception: text('reception').notNull(),
    basis: text('basis').notNull(),
    heldBy: text('held_by'),
    evidenceCited: text('evidence_cited')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    limits: text('limits')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t) => [
    ...contentChecks('claims', t),
    index('claims_site_idx').on(t.siteId),
    check('claims_side_check', oneOf('side', VIEW_SIDES)),
    check('claims_reception_check', oneOf('reception', RECEPTION)),
    check('claims_basis_check', oneOf('basis', BASIS)),
    check('claims_question_has_side', sql`(${t.questionId} IS NULL) = (${t.side} IS NULL)`),
  ]
);

/** Who argues which claim, in the authored order. */
export const claimProponents = pgTable(
  'claim_proponents',
  {
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claims.id, { onDelete: 'cascade' }),
    proponentId: uuid('proponent_id')
      .notNull()
      .references(() => proponents.id),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.claimId, t.proponentId] }),
    index('claim_proponents_proponent_idx').on(t.proponentId),
  ]
);

/** Sources a claim cites (contract: Claim.sourceSlugs). */
export const claimSources = pgTable(
  'claim_sources',
  {
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claims.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => sources.id),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.claimId, t.sourceId] }),
    index('claim_sources_source_idx').on(t.sourceId),
  ]
);

/** Sources a timeline event cites (contract: TimelineEvent.sourceSlugs). */
export const timelineEventSources = pgTable(
  'timeline_event_sources',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => timelineEvents.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => sources.id),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.sourceId] }),
    index('timeline_event_sources_source_idx').on(t.sourceId),
  ]
);

/** Proposed alignments. Whether one holds is computed (lib/astro/alignment.ts), never stored. */
export const alignmentHypotheses = pgTable(
  'alignment_hypotheses',
  {
    ...contentColumns(),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id),
    structureId: uuid('structure_id')
      .notNull()
      .references(() => structures.id),
    claimId: uuid('claim_id').references(() => claims.id),
    title: text('title').notNull(),
    axisLabel: text('axis_label').notNull(),
    kind: text('kind').notNull(),
    meridian: text('meridian'),
    /** Degrees: an altitude for culminations, an azimuth from true north otherwise. */
    axisDeg: doublePrecision('axis_deg').notNull(),
    axisUncertaintyDeg: doublePrecision('axis_uncertainty_deg').notNull(),
    /** Celestial target key, e.g. `star:HIP-26727` (the star catalog holds the numbers). */
    targetKey: text('target_key').notNull(),
    targetName: text('target_name').notNull(),
    /** Astronomical years. */
    epochStart: integer('epoch_start').notNull(),
    epochEnd: integer('epoch_end').notNull(),
  },
  (t) => [
    ...contentChecks('alignment_hypotheses', t),
    index('alignment_hypotheses_site_idx').on(t.siteId),
    check('alignment_hypotheses_kind_check', oneOf('kind', ALIGNMENT_KINDS)),
    check('alignment_hypotheses_meridian_check', oneOf('meridian', MERIDIAN_SIDES)),
    check(
      'alignment_hypotheses_culmination_meridian',
      sql`${t.kind} <> 'culmination' OR ${t.meridian} IS NOT NULL`
    ),
    check('alignment_hypotheses_uncertainty', sql`${t.axisUncertaintyDeg} >= 0`),
    check('alignment_hypotheses_epochs', sql`${t.epochEnd} >= ${t.epochStart}`),
    check(
      'alignment_hypotheses_target_key',
      sql.raw(`target_key ~ '^(${TARGET_KINDS.join('|')}):[A-Za-z0-9-]+$'`)
    ),
  ]
);

/** Numerical-pattern claims in testable form. Whether one stands out is computed. */
export const numericalPatterns = pgTable(
  'numerical_patterns',
  {
    ...contentColumns(),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id),
    claimId: uuid('claim_id').references(() => claims.id),
    title: text('title').notNull(),
    /** Contract: PatternTerm. Slugs inside are checked by the seed and Zod on read. */
    numerator: jsonb('numerator').$type<z.input<typeof PatternTerm>>().notNull(),
    denominator: jsonb('denominator').$type<z.input<typeof PatternTerm>>().notNull(),
    target: doublePrecision('target').notNull(),
  },
  (t) => [
    ...contentChecks('numerical_patterns', t),
    index('numerical_patterns_site_idx').on(t.siteId),
    check('numerical_patterns_target_positive', sql`${t.target} > 0`),
  ]
);

// ---------------------------------------------------------------------------
// Ingestion (milestone 6). AI output lands here first, never in the public tables
// above (planning handoff, section 8, rule 4): a person reviews each candidate and
// promotion copies approved ones into the public tables. Payloads follow the
// versioned envelope in lib/contracts/ingestion.ts and are validated by Zod on write
// and read.

/**
 * The exact text a run extracted from, so passage verification can be repeated. For
 * podcasts and videos this holds only the hand-captured snippet, never a full
 * transcript. `source_id` is set when the source is registered in `sources`;
 * candidates from an unregistered source can't be promoted until it is.
 */
export const sourceSnapshots = pgTable(
  'source_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceSlug: text('source_slug').notNull(),
    sourceId: uuid('source_id').references(() => sources.id),
    text: text('text').notNull(),
    /** SHA-256 (hex) of `text` as UTF-8. */
    contentHash: text('content_hash').notNull(),
    retrievedAt: timestamp('retrieved_at', { withTimezone: true }).notNull(),
    url: text('url'),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('source_snapshots_source_hash_unique').on(t.sourceSlug, t.contentHash),
    check('source_snapshots_slug_format', sql`${t.sourceSlug} ~ ${sql.raw(`'${SLUG_PATTERN}'`)}`),
    check('source_snapshots_hash_format', sql`${t.contentHash} ~ '^[0-9a-f]{64}$'`),
  ]
);

/** One extraction run over one snapshot: what ran, with which settings, and what it found. */
export const ingestionRuns = pgTable(
  'ingestion_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    snapshotId: uuid('snapshot_id')
      .notNull()
      .references(() => sourceSnapshots.id),
    sourceSlug: text('source_slug').notNull(),
    siteSlug: text('site_slug').notNull(),
    provider: text('provider').notNull(),
    /** The model the provider reported (or the alias asked for). */
    model: text('model').notNull(),
    promptVersion: text('prompt_version').notNull(),
    /** INGESTION_SCHEMA_VERSION the payloads were written with. */
    payloadSchemaVersion: integer('payload_schema_version').notNull(),
    config: jsonb('config').$type<RunConfig>().notNull(),
    stats: jsonb('stats').$type<RunStats>().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('ingestion_runs_snapshot_idx').on(t.snapshotId),
    check('ingestion_runs_provider_check', oneOf('provider', INGEST_PROVIDERS)),
    check('ingestion_runs_finished_after_start', sql`${t.finishedAt} >= ${t.startedAt}`),
  ]
);

/** AI output awaiting review. Never read by the public site. */
export const extractionCandidates = pgTable(
  'extraction_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => ingestionRuns.id, { onDelete: 'cascade' }),
    /** Order within the run's output. */
    position: integer('position').notNull(),
    kind: text('kind').notNull(),
    /** The model's item exactly as returned, for audit and re-normalization. */
    extracted: jsonb('extracted').$type<ExtractedItem['item']>().notNull(),
    /** Normalized payload (envelope contract for `kind`); null when it failed validation. */
    payload: jsonb('payload').$type<CandidatePayload>(),
    quote: text('quote').notNull(),
    locator: jsonb('locator').$type<Locator>().notNull(),
    /** Set by lib/ingest/verify.ts against the run's snapshot, never by hand. */
    passageVerified: boolean('passage_verified').notNull(),
    /** Span of the quote in the snapshot text (JS string offsets). */
    charStart: integer('char_start'),
    charEnd: integer('char_end'),
    /** Places in the snapshot the quote matches (more than one needs a closer look). */
    quoteOccurrences: integer('quote_occurrences').notNull().default(0),
    normalizationVersion: integer('normalization_version').notNull(),
    /** Duplicates of and conflicts with approved records (lib/ingest/compare.ts). */
    findings: jsonb('findings')
      .$type<Finding[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    validationErrors: text('validation_errors')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: text('status').notNull().default('pending'),
    reviewerNotes: text('reviewer_notes'),
    /** Plain text user id (no foreign key into neon_auth). */
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    /** The public record this candidate became, once promoted. */
    promotedRecordId: uuid('promoted_record_id'),
    promotedSlug: text('promoted_slug'),
    /** The evidence row promotion created for this candidate's passage. */
    promotedEvidenceId: uuid('promoted_evidence_id').references(() => evidence.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('extraction_candidates_run_idx').on(t.runId),
    index('extraction_candidates_status_idx').on(t.status),
    check('extraction_candidates_kind_check', oneOf('kind', CANDIDATE_KINDS)),
    check('extraction_candidates_status_check', oneOf('status', CANDIDATE_STATUSES)),
    check(
      'extraction_candidates_span',
      sql`(${t.passageVerified} AND ${t.charStart} >= 0 AND ${t.charEnd} > ${t.charStart} AND ${t.quoteOccurrences} > 0) OR (NOT ${t.passageVerified} AND ${t.charStart} IS NULL AND ${t.charEnd} IS NULL AND ${t.quoteOccurrences} = 0)`
    ),
    check('extraction_candidates_findings_array', sql`jsonb_typeof(${t.findings}) = 'array'`),
    // Only a verified, valid candidate can be approved, and only an approved one promoted.
    check(
      'extraction_candidates_approvable',
      sql`${t.status} <> 'approved' OR (${t.passageVerified} AND ${t.payload} IS NOT NULL AND cardinality(${t.validationErrors}) = 0)`
    ),
    check(
      'extraction_candidates_promoted_when_approved',
      sql`(${t.promotedRecordId} IS NULL AND ${t.promotedSlug} IS NULL) OR ${t.status} = 'approved'`
    ),
    check(
      'extraction_candidates_evidence_when_promoted',
      sql`${t.promotedEvidenceId} IS NULL OR ${t.promotedRecordId} IS NOT NULL`
    ),
    check(
      'extraction_candidates_promoted_slug_format',
      sql`${t.promotedSlug} ~ ${sql.raw(`'${SLUG_PATTERN}'`)}`
    ),
    check(
      'extraction_candidates_reviewed',
      sql`${t.status} = 'pending' OR (${t.reviewedBy} IS NOT NULL AND ${t.reviewedAt} IS NOT NULL)`
    ),
  ]
);

/**
 * Claim label history (planning handoff, section 5): every reception and basis a
 * claim has had, who set it, when, and the evidence cited as its basis. The current
 * pair also sits on `claims`; a new row here is written with every change. Rows come
 * from approved label candidates (with evidence) or from a reviewer choosing a new
 * claim's reception at promotion (no cited basis yet, so `evidence_id` is null).
 */
export const claimLabels = pgTable(
  'claim_labels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claims.id, { onDelete: 'cascade' }),
    reception: text('reception').notNull(),
    basis: text('basis').notNull(),
    /** The labels this row replaced; null for a claim's first label. */
    previousReception: text('previous_reception'),
    previousBasis: text('previous_basis'),
    /** The cited basis: a passage stating where the claim stands. */
    evidenceId: uuid('evidence_id').references(() => evidence.id),
    /** Plain text user id (no foreign key into neon_auth). */
    setBy: text('set_by').notNull(),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
    /** The review candidate this label came from, if any. */
    candidateId: uuid('candidate_id').references(() => extractionCandidates.id),
    note: text('note'),
  },
  (t) => [
    index('claim_labels_claim_idx').on(t.claimId, t.setAt),
    check('claim_labels_reception_check', oneOf('reception', RECEPTION)),
    check('claim_labels_basis_check', oneOf('basis', BASIS)),
    check('claim_labels_previous_reception_check', oneOf('previous_reception', RECEPTION)),
    check('claim_labels_previous_basis_check', oneOf('previous_basis', BASIS)),
  ]
);
