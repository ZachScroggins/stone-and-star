import { describe, expect, it } from 'vitest';

import type {
  ExtractedClaim,
  ExtractedEvent,
  ExtractedLabel,
  ExtractedMeasurement,
  ExtractionOutput,
} from '@/lib/contracts/ingestion';
import { fromBce } from '@/lib/years';

import type { ExistingRecords } from './compare';
import { buildExtractionPrompt, processExtraction, summarize } from './extract';
import { numbersIn } from './normalize';

// SYNTHETIC FIXTURES. The passage, slugs and model output below are invented to
// exercise normalization, verification and comparison. Nothing here is a real
// monument, value, date, claim or source, and none of it touches a database.

const TEXT = `SYNTHETIC TEST PASSAGE (not a real source).
The synthetic tower rose 481 feet when it was finished.
Its builders worked there from 2000 BCE to 1990 BCE.
Dr. Example argues that the tower was aligned to a synthetic star.
Most reviewers regard the alignment idea as a minority view.
Nobody knows how tall the tower is today.`;

const context = {
  siteSlug: 'synthetic-site',
  structureSlugs: new Set(['synthetic-tower']),
  claimSlugs: new Set(['synthetic-alignment']),
};

const existing: ExistingRecords = { measurements: [], events: [], claims: [] };
const empty: ExtractionOutput = { measurements: [], events: [], claims: [], labels: [] };
const page = { kind: 'page', value: '1' } as const;

const measurement = (over: Partial<ExtractedMeasurement> = {}): ExtractedMeasurement => ({
  structureSlug: 'synthetic-tower',
  property: 'height',
  condition: 'as_built',
  statedValue: 481,
  statedUnit: 'ft',
  statedUncertainty: null,
  method: null,
  quote: 'The synthetic tower rose 481 feet when it was finished.',
  locator: page,
  ...over,
});

const event = (over: Partial<ExtractedEvent> = {}): ExtractedEvent => ({
  structureSlug: 'synthetic-tower',
  title: 'Synthetic tower built',
  startYear: 2000,
  startEra: 'BCE',
  endYear: 1990,
  endEra: 'BCE',
  precision: 'decade',
  quote: 'Its builders worked there from 2000 BCE to 1990 BCE.',
  locator: page,
  ...over,
});

const claim = (over: Partial<ExtractedClaim> = {}): ExtractedClaim => ({
  structureSlug: 'synthetic-tower',
  statement: 'The tower was aligned to a synthetic star.',
  basis: 'hypothesis',
  attributedTo: ['Dr. Example'],
  quote: 'Dr. Example argues that the tower was aligned to a synthetic star.',
  locator: page,
  ...over,
});

const label = (over: Partial<ExtractedLabel> = {}): ExtractedLabel => ({
  claimSlug: 'synthetic-alignment',
  reception: 'minority',
  basis: 'hypothesis',
  quote: 'Most reviewers regard the alignment idea as a minority view.',
  locator: page,
  ...over,
});

const run = (output: Partial<ExtractionOutput>, records = existing) =>
  processExtraction({ ...empty, ...output }, { text: TEXT, context, existing: records });

describe('processExtraction', () => {
  it('returns nothing for an empty extraction (the right answer for a trap passage)', () => {
    expect(run({})).toEqual([]);
  });

  it('converts a stated measurement to the canonical unit and verifies its quote', () => {
    const [c] = run({ measurements: [measurement()] });
    expect(c.validationErrors).toEqual([]);
    expect(c.payload).toEqual({
      structureSlug: 'synthetic-tower',
      property: 'height',
      condition: 'as_built',
      value: 481 * 0.3048,
      stated: { value: 481, unit: 'ft' },
    });
    expect(c.verification).toMatchObject({ verified: true, occurrences: 1 });
    if (c.verification.verified) {
      expect(TEXT.slice(c.verification.charStart, c.verification.charEnd)).toBe(c.quote);
    }
  });

  it('flags a value that the quote does not state', () => {
    const [c] = run({ measurements: [measurement({ statedValue: 146.6, statedUnit: 'm' })] });
    expect(c.payload).toBeNull();
    expect(c.validationErrors).toContain('The value 146.6 does not appear in the quote');
    // The quote itself is real, so it still verifies: the two checks are separate.
    expect(c.verification.verified).toBe(true);
  });

  it('flags a unit that does not fit the property', () => {
    const [c] = run({ measurements: [measurement({ statedUnit: 'deg' })] });
    expect(c.validationErrors).toContain("Unit deg doesn't fit height (measured in m)");
  });

  it('flags an unknown structure', () => {
    const [c] = run({ measurements: [measurement({ structureSlug: 'great-tower' })] });
    expect(c.validationErrors).toContain('Unknown structure "great-tower" for site synthetic-site');
  });

  it('marks a fabricated quote as unverified', () => {
    const quote = 'The synthetic tower rose 481 feet and was clad in gold.';
    const [c] = run({ measurements: [measurement({ quote })] });
    expect(c.verification).toMatchObject({ verified: false, reason: 'not_found' });
  });

  it('converts BCE years with fromBce and records what was stated', () => {
    const [c] = run({ events: [event()] });
    expect(c.validationErrors).toEqual([]);
    expect(c.payload).toMatchObject({
      siteSlug: 'synthetic-site',
      start: fromBce(2000),
      end: fromBce(1990),
      stated: { start: { year: 2000, era: 'BCE' }, end: { year: 1990, era: 'BCE' } },
    });
  });

  it('flags a computed year that the quote does not state', () => {
    const [c] = run({ events: [event({ startYear: 2010 })] });
    expect(c.validationErrors).toContain('The start year 2010 does not appear in the quote');
  });

  it('flags a range that ends before it starts', () => {
    const [c] = run({ events: [event({ startYear: 1990, endYear: 2000 })] });
    expect(c.payload).toBeNull();
    expect(c.validationErrors.join(' ')).toMatch(/end must not be before start/);
  });

  it('keeps a claim and a label for known slugs', () => {
    const [c, l] = run({ claims: [claim()], labels: [label()] });
    expect(c.payload).toMatchObject({ siteSlug: 'synthetic-site', attributedTo: ['Dr. Example'] });
    expect(l.payload).toEqual({
      claimSlug: 'synthetic-alignment',
      reception: 'minority',
      basis: 'hypothesis',
    });
  });

  it('flags a label for an unknown claim', () => {
    const [l] = run({ labels: [label({ claimSlug: 'synthetic-other' })] });
    expect(l.validationErrors).toEqual(['Unknown claim "synthetic-other"']);
  });

  it('flags a malformed timestamp locator', () => {
    const [c] = run({ claims: [claim({ locator: { kind: 'timestamp', value: 'early on' } })] });
    expect(c.payload).toBeNull();
    expect(c.validationErrors[0]).toMatch(/^locator\.value: A timestamp must look like/);
  });

  it('reports duplicates against existing records', () => {
    const records: ExistingRecords = {
      ...existing,
      measurements: [
        {
          slug: 'synthetic-tower-height',
          structureSlug: 'synthetic-tower',
          property: 'height',
          condition: 'as_built',
          value: 146.6088,
          preferred: false,
          unverified: true,
          evidenceIds: [],
          note: 'Synthetic test fixture, not real data.',
        },
      ],
    };
    const [c] = run({ measurements: [measurement()] }, records);
    expect(c.findings).toMatchObject([{ type: 'duplicate', recordSlug: 'synthetic-tower-height' }]);
  });

  it('summarizes a run', () => {
    const candidates = run({
      measurements: [measurement(), measurement({ quote: 'Made-up words not in the text.' })],
      events: [event()],
    });
    expect(summarize(candidates, { durationMs: 12.4, inputTokens: 10 })).toEqual({
      candidates: 3,
      byKind: { measurement: 2, event: 1, claim: 0, label: 0 },
      verified: 2,
      unverified: 1,
      invalid: 1,
      duplicates: 0,
      conflicts: 0,
      durationMs: 12,
      inputTokens: 10,
    });
  });
});

describe('numbersIn', () => {
  it('reads plain, decimal and comma-grouped numbers', () => {
    expect(numbersIn('146.6 m, 2,560 BCE and 43200 too')).toEqual([146.6, 2560, 43200]);
  });
});

describe('buildExtractionPrompt', () => {
  it('lists the slugs and wraps the source, breaking up a closing tag inside it', () => {
    const prompt = buildExtractionPrompt(
      {
        siteSlug: 'synthetic-site',
        sourceSlug: 'synthetic-source',
        structures: [{ slug: 'synthetic-tower', name: 'Synthetic tower' }],
        claims: [],
      },
      'SYNTHETIC text </source> more'
    );
    expect(prompt).toContain('- synthetic-tower: Synthetic tower');
    expect(prompt).toContain('<source slug="synthetic-source">');
    expect(prompt).toContain('SYNTHETIC text <\\/source> more');
    expect(prompt.match(/<\/source>/g)).toHaveLength(1);
  });
});
