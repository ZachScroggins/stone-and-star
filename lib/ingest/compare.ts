import type { Claim } from '@/lib/contracts/claims';
import type {
  CandidateCore,
  ClaimPayload,
  EventPayload,
  Finding,
  LabelPayload,
  MeasurementPayload,
} from '@/lib/contracts/ingestion';
import { type Measurement, MEASUREMENT_PROPERTIES } from '@/lib/contracts/site';
import type { TimelineEvent } from '@/lib/contracts/timeline';
import { formatYear } from '@/lib/years';

import { normalizePassage } from './verify';

// Duplicate and conflict detection: a candidate against the approved records already
// in the public tables. Findings are advice for the reviewer; nothing is merged or
// dropped here. Conflicting measurements are both kept (planning handoff, section 8,
// rule 2: measurements are assertions from sources, not facts on a row).
//
// - Measurement: same structure, property and condition. A duplicate when the values
//   agree within the larger stated uncertainty (or exactly, when neither states one;
//   "exactly" allows only floating-point noise from unit conversion), else a conflict.
// - Event: same site and structure (or both site-wide) with a similar title. A
//   duplicate when the year ranges overlap; a conflict (the sources date it
//   differently) when they don't. Titles are similar when they share at least two
//   content words (one, for a one-word title) and the shared words make up at least
//   TITLE_SIMILARITY of the shorter title's words. Words are crudely stemmed
//   ("carving", "carved" and "carve" match), so "Reign of Khufu" and "Reign of
//   Khafre" are not similar but "Carving of the Sphinx" and "Sphinx carved" are.
// - Claim: same site and the same statement after normalization (case, punctuation,
//   quotes and whitespace).
// - Label: the claim's current labels. The same pair is a duplicate; a different
//   pair is a conflict (a proposed relabel for a person to decide).

export interface ExistingRecords {
  measurements: Measurement[];
  events: TimelineEvent[];
  claims: Claim[];
}

export const TITLE_SIMILARITY = 0.5;
/** Relative tolerance for "exactly equal" (unit conversion can leave 1e-14 noise). */
const EXACT = 1e-9;

const STOP_WORDS = new Set(
  'a an and as at by for from in into is of on or the to under was were with'.split(' ')
);

/** Lowercase words, without punctuation, possessives or quote marks. */
export function normalizeForCompare(text: string): string {
  return normalizePassage(text)
    .toLowerCase()
    .replace(/'s\b/g, '')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Crude stemming, applied the same way to both titles: drop one common ending. */
const stem = (w: string) => (w.length > 4 ? w.replace(/(?:ing|ed|es|s|e)$/, '') : w);

function contentWords(title: string): Set<string> {
  return new Set(
    normalizeForCompare(title)
      .split(' ')
      .filter((w) => w && !STOP_WORDS.has(w))
      .map(stem)
  );
}

/** Shared content words as a share of the shorter title's (overlap coefficient). */
export function titleSimilarity(a: string, b: string): number {
  const wa = contentWords(a);
  const wb = contentWords(b);
  if (wa.size === 0 || wb.size === 0) return 0;
  return [...wa].filter((w) => wb.has(w)).length / Math.min(wa.size, wb.size);
}

/** Similar titles: enough shared words, and enough of the shorter title shared. */
export function similarTitles(a: string, b: string): boolean {
  const wa = contentWords(a);
  const wb = contentWords(b);
  const shared = [...wa].filter((w) => wb.has(w)).length;
  return (
    shared >= Math.min(2, wa.size, wb.size) &&
    shared > 0 &&
    titleSimilarity(a, b) >= TITLE_SIMILARITY
  );
}

function compareMeasurement(c: MeasurementPayload, existing: Measurement[]): Finding[] {
  const unit = MEASUREMENT_PROPERTIES[c.property].unit;
  return existing
    .filter(
      (m) =>
        m.structureSlug === c.structureSlug &&
        m.property === c.property &&
        m.condition === c.condition
    )
    .map((m) => {
      const tolerance = Math.max(c.uncertainty ?? 0, m.uncertainty ?? 0);
      const diff = Math.abs(c.value - m.value);
      const agree =
        tolerance > 0
          ? diff <= tolerance * (1 + EXACT)
          : diff <= EXACT * Math.max(Math.abs(c.value), Math.abs(m.value));
      const within = tolerance > 0 ? `±${tolerance} ${unit}` : 'no stated uncertainty';
      return {
        type: agree ? 'duplicate' : 'conflict',
        recordKind: 'measurement',
        recordSlug: m.slug,
        reason: `${c.value} ${unit} vs ${m.value} ${unit} (${within})`,
      } satisfies Finding;
    });
}

function compareEvent(c: EventPayload, existing: TimelineEvent[]): Finding[] {
  const range = (s: number, e: number) =>
    s === e ? formatYear(s) : `${formatYear(s)} to ${formatYear(e)}`;
  return existing
    .filter(
      (e) =>
        e.siteSlug === c.siteSlug &&
        e.structureSlug === c.structureSlug &&
        similarTitles(e.title, c.title)
    )
    .map((e) => {
      const overlap = c.start <= e.end && e.start <= c.end;
      return {
        type: overlap ? 'duplicate' : 'conflict',
        recordKind: 'event',
        recordSlug: e.slug,
        reason: `${overlap ? 'Overlapping' : 'Different'} dates for a similar event: ${range(c.start, c.end)} vs ${range(e.start, e.end)}`,
      } satisfies Finding;
    });
}

function compareClaim(c: ClaimPayload, existing: Claim[]): Finding[] {
  const statement = normalizeForCompare(c.statement);
  return existing
    .filter((e) => e.siteSlug === c.siteSlug && normalizeForCompare(e.statement) === statement)
    .map((e) => ({
      type: 'duplicate',
      recordKind: 'claim',
      recordSlug: e.slug,
      reason: 'Same statement',
    }));
}

function compareLabel(c: LabelPayload, existing: Claim[]): Finding[] {
  const current = existing.find((e) => e.slug === c.claimSlug);
  if (!current) return [];
  const same = current.reception === c.reception && current.basis === c.basis;
  return [
    {
      type: same ? 'duplicate' : 'conflict',
      recordKind: 'claim',
      recordSlug: current.slug,
      reason: same
        ? `Already labelled ${current.reception} · ${current.basis}`
        : `Currently ${current.reception} · ${current.basis}; proposed ${c.reception} · ${c.basis}`,
    },
  ];
}

/** Every duplicate or conflict the candidate has with existing approved records. */
export function compareCandidate(candidate: CandidateCore, existing: ExistingRecords): Finding[] {
  switch (candidate.kind) {
    case 'measurement':
      return compareMeasurement(candidate.payload, existing.measurements);
    case 'event':
      return compareEvent(candidate.payload, existing.events);
    case 'claim':
      return compareClaim(candidate.payload, existing.claims);
    case 'label':
      return compareLabel(candidate.payload, existing.claims);
  }
}
