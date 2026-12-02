import { z } from 'zod';

import {
  BASIS,
  CANDIDATE_KINDS,
  CANDIDATE_STATUSES,
  DATE_PRECISIONS,
  FINDING_TYPES,
  INGEST_PROVIDERS,
  LOCATOR_KINDS,
  MEASUREMENT_CONDITIONS,
  RECEPTION,
} from '@/lib/vocab';

import { MeasurementPropertyKey, Slug } from './site';

// The ingestion envelope (planning handoff, section 8, rule 4). AI output lands in
// `extraction_candidates` first; public tables only ever hold approved data. Two
// layers live here:
//
// - `ExtractionOutput`: what the extraction model returns. Kept simple (flat arrays,
//   nullable instead of optional, no unions) so structured output works on both
//   model paths. Numbers and years are as stated in the passage; the model never
//   converts units or eras.
// - `Candidate` / `ExtractionEnvelope`: the versioned, normalized form stored in
//   `extraction_candidates.payload`. Deterministic code (lib/ingest/normalize.ts)
//   converts units and years. Payloads are shaped like the matching public contract
//   minus provenance (slug, `unverified`, evidence), which promotion adds.
//
// Bump INGESTION_SCHEMA_VERSION for breaking changes; runs record the version their
// payloads were written with.

export const INGESTION_SCHEMA_VERSION = 1;

// ── Locators ────────────────────────────────────────────────────────────────────

/** `h:mm:ss`, `hh:mm:ss` or `mm:ss`. */
const TIMESTAMP = /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/;

/** Where the passage sits: a page, section or table, or a timestamp in an episode. */
export const Locator = z
  .object({
    kind: z.enum(LOCATOR_KINDS),
    value: z.string().trim().min(1),
  })
  .refine((l) => l.kind !== 'timestamp' || TIMESTAMP.test(l.value), {
    message: 'A timestamp must look like 1:02:03 or 02:03',
    path: ['value'],
  });
export type Locator = z.infer<typeof Locator>;

/** The evidence-table form of a locator, e.g. "p. 112", "section 3.2", "01:23:45". */
export function formatLocator(locator: Locator): string {
  switch (locator.kind) {
    case 'page':
      return `p. ${locator.value}`;
    case 'section':
      return `section ${locator.value}`;
    case 'table':
      return `table ${locator.value}`;
    case 'timestamp':
      return locator.value;
  }
}

// ── Units and years as stated ───────────────────────────────────────────────────

/**
 * Units a passage may state a measurement in, with the exact factor to the property's
 * canonical unit. Only defined conversions: no cubits or other units whose length is
 * itself a sourced, contested number.
 */
export const STATED_UNITS = {
  m: { canonical: 'm', factor: 1 },
  cm: { canonical: 'm', factor: 0.01 },
  km: { canonical: 'm', factor: 1000 },
  /** International foot (exact by definition). */
  ft: { canonical: 'm', factor: 0.3048 },
  deg: { canonical: 'deg', factor: 1 },
} as const;
export type StatedUnit = keyof typeof STATED_UNITS;
export const STATED_UNIT_KEYS = Object.keys(STATED_UNITS) as [StatedUnit, ...StatedUnit[]];

export const ERAS = ['BCE', 'CE'] as const;

/** A calendar year as the passage gives it (2560 BCE is `{ year: 2560, era: 'BCE' }`). */
export const StatedYear = z.object({
  year: z.number().int().positive(),
  era: z.enum(ERAS),
});
export type StatedYear = z.infer<typeof StatedYear>;

// ── What the model returns ──────────────────────────────────────────────────────

const quoteFields = {
  quote: z
    .string()
    .describe(
      'The exact words from the source that state this fact, copied character for character.'
    ),
  locator: z.object({
    kind: z.enum(LOCATOR_KINDS),
    value: z.string().describe('Page number, section, table, or timestamp (h:mm:ss) as given'),
  }),
};

export const ExtractedMeasurement = z.object({
  structureSlug: z.string().describe('One of the listed structure slugs'),
  property: MeasurementPropertyKey,
  condition: z.enum(MEASUREMENT_CONDITIONS),
  statedValue: z.number().describe('The number exactly as the passage states it'),
  statedUnit: z.enum(STATED_UNIT_KEYS),
  statedUncertainty: z.number().nullable().describe('Only if the passage states one'),
  method: z.string().nullable().describe('How it was measured, only if the passage says'),
  ...quoteFields,
});
export type ExtractedMeasurement = z.infer<typeof ExtractedMeasurement>;

export const ExtractedEvent = z.object({
  structureSlug: z.string().nullable().describe('One of the listed structure slugs, or null'),
  title: z.string(),
  startYear: z.number().int().describe('Calendar year as written (2560 for 2560 BCE)'),
  startEra: z.enum(ERAS),
  endYear: z.number().int().describe('Same as startYear for a single year'),
  endEra: z.enum(ERAS),
  precision: z.enum(DATE_PRECISIONS),
  ...quoteFields,
});
export type ExtractedEvent = z.infer<typeof ExtractedEvent>;

export const ExtractedClaim = z.object({
  structureSlug: z.string().nullable().describe('One of the listed structure slugs, or null'),
  statement: z.string().describe('The proposition, in one plain sentence'),
  basis: z.enum(BASIS),
  attributedTo: z
    .array(z.string())
    .describe('People or institutions the passage says hold it, as named there'),
  ...quoteFields,
});
export type ExtractedClaim = z.infer<typeof ExtractedClaim>;

export const ExtractedLabel = z.object({
  claimSlug: z.string().describe('One of the listed claim slugs'),
  reception: z.enum(RECEPTION),
  basis: z.enum(BASIS),
  ...quoteFields,
});
export type ExtractedLabel = z.infer<typeof ExtractedLabel>;

/** The extraction model's structured output. Empty arrays when the passage states nothing. */
export const ExtractionOutput = z.object({
  measurements: z.array(ExtractedMeasurement),
  events: z.array(ExtractedEvent),
  claims: z.array(ExtractedClaim),
  labels: z.array(ExtractedLabel),
});
export type ExtractionOutput = z.infer<typeof ExtractionOutput>;

/** One raw model item, tagged with its kind (stored as `extraction_candidates.extracted`). */
export type ExtractedItem =
  | { kind: 'measurement'; item: ExtractedMeasurement }
  | { kind: 'event'; item: ExtractedEvent }
  | { kind: 'claim'; item: ExtractedClaim }
  | { kind: 'label'; item: ExtractedLabel };

// ── Normalized payloads (stored) ────────────────────────────────────────────────

/** Measurement contract minus provenance, slug and `preferred` (a reviewer's call). */
export const MeasurementPayload = z.object({
  structureSlug: Slug,
  property: MeasurementPropertyKey,
  condition: z.enum(MEASUREMENT_CONDITIONS),
  /** In the property's canonical unit (converted by code). */
  value: z.number().positive(),
  uncertainty: z.number().nonnegative().optional(),
  method: z.string().min(1).optional(),
  /** What the passage said, before conversion. */
  stated: z.object({
    value: z.number().positive(),
    unit: z.enum(STATED_UNIT_KEYS),
    uncertainty: z.number().nonnegative().optional(),
  }),
});
export type MeasurementPayload = z.infer<typeof MeasurementPayload>;

/** TimelineEvent contract minus provenance, slug, passage (the quote) and sources (the run's). */
export const EventPayload = z
  .object({
    siteSlug: Slug,
    structureSlug: Slug.nullable(),
    title: z.string().min(1),
    /** Astronomical years (1 BCE = 0), converted by code with fromBce()/fromCe(). */
    start: z.number().int(),
    end: z.number().int(),
    precision: z.enum(DATE_PRECISIONS),
    stated: z.object({ start: StatedYear, end: StatedYear }),
  })
  .refine((e) => e.end >= e.start, { message: 'end must not be before start', path: ['end'] });
export type EventPayload = z.infer<typeof EventPayload>;

/**
 * Claim contract minus provenance, slug, question/side and reception. Reception is a
 * label (a separate candidate kind), set or approved by a person. `basis` is the
 * model's suggestion.
 */
export const ClaimPayload = z.object({
  siteSlug: Slug,
  structureSlug: Slug.nullable(),
  statement: z.string().min(1),
  basis: z.enum(BASIS),
  /** Names as the passage gives them; a reviewer maps them to proponent records. */
  attributedTo: z.array(z.string().min(1)),
});
export type ClaimPayload = z.infer<typeof ClaimPayload>;

/** A label for an existing claim (the claim_labels shape, minus who set it and when). */
export const LabelPayload = z.object({
  claimSlug: Slug,
  reception: z.enum(RECEPTION),
  basis: z.enum(BASIS),
});
export type LabelPayload = z.infer<typeof LabelPayload>;

const candidateFields = { quote: z.string().min(1), locator: Locator };

export const Candidate = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('measurement'), payload: MeasurementPayload, ...candidateFields }),
  z.object({ kind: z.literal('event'), payload: EventPayload, ...candidateFields }),
  z.object({ kind: z.literal('claim'), payload: ClaimPayload, ...candidateFields }),
  z.object({ kind: z.literal('label'), payload: LabelPayload, ...candidateFields }),
]);
export type Candidate = z.infer<typeof Candidate>;
export type CandidatePayload = Candidate['payload'];
/** A candidate's kind and payload, still discriminated by kind. */
export type CandidateCore = Candidate extends infer C
  ? C extends Candidate
    ? Pick<C, 'kind' | 'payload'>
    : never
  : never;

/** Payload schema per kind, for validating a stored `payload` column. */
export const PAYLOAD_SCHEMAS = {
  measurement: MeasurementPayload,
  event: EventPayload,
  claim: ClaimPayload,
  label: LabelPayload,
} as const;

/** One run's normalized output: the versioned envelope. */
export const ExtractionEnvelope = z.object({
  schemaVersion: z.literal(INGESTION_SCHEMA_VERSION),
  sourceSlug: Slug,
  siteSlug: Slug,
  candidates: z.array(Candidate),
});
export type ExtractionEnvelope = z.infer<typeof ExtractionEnvelope>;

// ── Review results stored with each candidate ───────────────────────────────────

/** Passage verification (lib/ingest/verify.ts). Spans are JS string (UTF-16) offsets. */
export const Verification = z.discriminatedUnion('verified', [
  z.object({
    verified: z.literal(true),
    charStart: z.number().int().nonnegative(),
    charEnd: z.number().int().positive(),
    /** How many places in the snapshot match; more than one needs a reviewer's eye. */
    occurrences: z.number().int().positive(),
    normalizationVersion: z.number().int().positive(),
  }),
  z.object({
    verified: z.literal(false),
    reason: z.enum(['empty', 'too_short', 'not_found']),
    normalizationVersion: z.number().int().positive(),
  }),
]);
export type Verification = z.infer<typeof Verification>;

/** A duplicate of, or conflict with, an existing approved record (lib/ingest/compare.ts). */
export const Finding = z.object({
  type: z.enum(FINDING_TYPES),
  recordKind: z.enum(CANDIDATE_KINDS),
  recordSlug: Slug,
  reason: z.string().min(1),
});
export type Finding = z.infer<typeof Finding>;

export { CANDIDATE_KINDS, CANDIDATE_STATUSES, INGEST_PROVIDERS };

/** Run configuration recorded with each run, so a run can be repeated. */
export const RunConfig = z.object({
  provider: z.enum(INGEST_PROVIDERS),
  siteSlug: Slug,
  maxOutputTokens: z.number().int().positive().optional(),
  normalizationVersion: z.number().int().positive(),
  minQuoteLength: z.number().int().positive(),
});
export type RunConfig = z.infer<typeof RunConfig>;

/** Counts recorded with each run. */
export const RunStats = z.object({
  candidates: z.number().int().nonnegative(),
  byKind: z.record(z.enum(CANDIDATE_KINDS), z.number().int().nonnegative()),
  verified: z.number().int().nonnegative(),
  unverified: z.number().int().nonnegative(),
  invalid: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
  conflicts: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative(),
});
export type RunStats = z.infer<typeof RunStats>;
