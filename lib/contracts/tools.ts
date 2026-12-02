import { z } from 'zod';

import { SceneAction } from '@/lib/scene/actions';
import { BASIS, MEASUREMENT_CONDITIONS, RECEPTION, SOURCE_TYPES, VIEW_SIDES } from '@/lib/vocab';

import { PatternTerm } from './coincidence';
import { Slug } from './site';

// The guide's tools (milestone 5). One contract per tool: the AI SDK tools (API
// path), the MCP server (local Claude Code path) and the UI's activity trace all
// import these. Bump TOOLS_SCHEMA_VERSION for breaking changes; prefer additive ones.

export const TOOLS_SCHEMA_VERSION = 1;

export const TOOL_NAMES = [
  'searchEvidence',
  'getMeasurement',
  'calculateRatio',
  'updateScene',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

// ── searchEvidence ──────────────────────────────────────────────────────────────

export const EVIDENCE_KINDS = [
  'claim',
  'question',
  'timeline',
  'alignment',
  'pattern',
  'measurement',
  'proponent',
] as const;

export const SearchEvidenceInput = z.object({
  query: z.string().trim().min(2).max(200).describe('Plain-language search terms'),
  kinds: z
    .array(z.enum(EVIDENCE_KINDS))
    .min(1)
    .optional()
    .describe('Limit the search to these record kinds'),
  /** Default 6. Optional rather than defaulted: MCP clients reject Zod defaults. */
  limit: z.number().int().min(1).max(10).optional(),
});

export const SourceRef = z.object({
  slug: Slug,
  title: z.string(),
  authors: z.array(z.string()),
  url: z.string().optional(),
  type: z.enum(SOURCE_TYPES),
  unverified: z.boolean(),
});
export type SourceRef = z.infer<typeof SourceRef>;

export const EvidenceRecord = z.object({
  kind: z.enum(EVIDENCE_KINDS),
  slug: Slug,
  title: z.string(),
  /** The record in plain words: statement, labels, who argues it, limits. */
  text: z.string(),
  reception: z.enum(RECEPTION).optional(),
  basis: z.enum(BASIS).optional(),
  side: z.enum(VIEW_SIDES).optional(),
  structureSlug: Slug.nullable(),
  sourceSlugs: z.array(Slug),
  unverified: z.boolean(),
});
export type EvidenceRecord = z.infer<typeof EvidenceRecord>;

export const SearchEvidenceOutput = z.object({
  results: z.array(EvidenceRecord),
  sources: z.array(SourceRef),
  /** Caveats the guide must pass on, e.g. that records are placeholders. */
  notes: z.array(z.string()),
});
export type SearchEvidenceOutput = z.infer<typeof SearchEvidenceOutput>;

// ── getMeasurement ──────────────────────────────────────────────────────────────

export const GetMeasurementInput = z.object({
  structure: Slug.describe('Structure slug, e.g. great-pyramid, khafre-pyramid'),
  property: z
    .string()
    .optional()
    .describe(
      'Stored: height, base-side-length, side-slope. Derived: perimeter, half-base, base-diagonal, slant-height'
    ),
  condition: z.enum(MEASUREMENT_CONDITIONS).optional(),
});

export const GetMeasurementOutput = z.object({
  structure: z.object({ slug: Slug, name: z.string() }).nullable(),
  measurements: z.array(
    z.object({
      slug: Slug,
      property: z.string(),
      label: z.string(),
      condition: z.enum(MEASUREMENT_CONDITIONS),
      value: z.number(),
      unit: z.string(),
      uncertainty: z.number().optional(),
      /** Computed from stored measurements (e.g. perimeter from base side), never stored. */
      derived: z.boolean().optional(),
      unverified: z.boolean(),
    })
  ),
  notes: z.array(z.string()),
});
export type GetMeasurementOutput = z.infer<typeof GetMeasurementOutput>;

// ── calculateRatio ──────────────────────────────────────────────────────────────

export const CalculateRatioInput = z.object({
  numerator: PatternTerm,
  denominator: PatternTerm,
  /** A number the ratio is claimed to equal, e.g. 43200. Adds a chance test. */
  target: z.number().positive().optional(),
});

export const CalculateRatioOutput = z.object({
  ok: z.boolean(),
  numerator: z.object({ label: z.string(), value: z.number().nullable() }),
  denominator: z.object({ label: z.string(), value: z.number().nullable() }),
  value: z.number().nullable(),
  target: z
    .object({
      target: z.number(),
      /** value ÷ target − 1. */
      offset: z.number(),
      /** Chance that one ratio, named in advance, lands this close. */
      chanceIfNamedInAdvance: z.number(),
      /** Chance that at least one ratio the data offers lands this close to the target's digits. */
      chanceInFullSearch: z.number(),
      candidatesSearched: z.number().int(),
    })
    .nullable(),
  assumptions: z.array(z.string()),
  notes: z.array(z.string()),
});
export type CalculateRatioOutput = z.infer<typeof CalculateRatioOutput>;

// ── updateScene ─────────────────────────────────────────────────────────────────

export const UpdateSceneInput = z.object({
  actions: z.array(SceneAction).min(1).max(6),
});

/** The server checks the actions; the browser applies `applied` to the scene store. */
export const UpdateSceneOutput = z.object({
  applied: z.array(SceneAction),
  rejected: z.array(z.object({ action: z.unknown(), reason: z.string() })),
});
export type UpdateSceneOutput = z.infer<typeof UpdateSceneOutput>;
