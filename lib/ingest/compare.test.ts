import { describe, expect, it } from 'vitest';

import type { Claim } from '@/lib/contracts/claims';
import type { CandidateCore, EventPayload, MeasurementPayload } from '@/lib/contracts/ingestion';
import type { Measurement } from '@/lib/contracts/site';
import type { TimelineEvent } from '@/lib/contracts/timeline';
import { fromBce } from '@/lib/years';

import {
  compareCandidate,
  type ExistingRecords,
  normalizeForCompare,
  similarTitles,
  titleSimilarity,
} from './compare';

// SYNTHETIC FIXTURES. Made-up records (slugs start with `synthetic-`) to exercise the
// comparison rules; no real structure, value, date or claim.

const NOTE = 'Synthetic test fixture, not real data.';
const provenance = { unverified: true, evidenceIds: [], note: NOTE };

const measurement = (over: Partial<Measurement>): Measurement => ({
  ...provenance,
  slug: 'synthetic-tower-height',
  structureSlug: 'synthetic-tower',
  property: 'height',
  condition: 'as_built',
  value: 100,
  preferred: false,
  ...over,
});

const event = (over: Partial<TimelineEvent>): TimelineEvent => ({
  ...provenance,
  slug: 'synthetic-tower-built',
  siteSlug: 'synthetic-site',
  structureSlug: 'synthetic-tower',
  title: 'Synthetic tower built',
  start: fromBce(2000),
  end: fromBce(1990),
  precision: 'decade',
  sourceSlugs: [],
  alternatives: [],
  ...over,
});

const claim = (over: Partial<Claim>): Claim => ({
  ...provenance,
  slug: 'synthetic-tower-claim',
  siteSlug: 'synthetic-site',
  structureSlug: null,
  questionSlug: null,
  side: null,
  statement: 'The synthetic tower was built in one season.',
  reception: 'unassessed',
  basis: 'hypothesis',
  proponentSlugs: [],
  evidenceCited: [],
  limits: [],
  sourceSlugs: [],
  ...over,
});

const none: ExistingRecords = { measurements: [], events: [], claims: [] };

const m = (over: Partial<MeasurementPayload>) =>
  ({
    kind: 'measurement',
    payload: {
      structureSlug: 'synthetic-tower',
      property: 'height',
      condition: 'as_built',
      value: 100,
      stated: { value: 100, unit: 'm' },
      ...over,
    },
  }) as const;

const e = (over: Partial<EventPayload>) =>
  ({
    kind: 'event',
    payload: {
      siteSlug: 'synthetic-site',
      structureSlug: 'synthetic-tower',
      title: 'Synthetic tower built',
      start: fromBce(2000),
      end: fromBce(1990),
      precision: 'decade',
      stated: { start: { year: 2000, era: 'BCE' }, end: { year: 1990, era: 'BCE' } },
      ...over,
    },
  }) as const;

describe('measurements', () => {
  it('finds nothing without a record for the same structure, property and condition', () => {
    const existing = {
      ...none,
      measurements: [
        measurement({ structureSlug: 'synthetic-other' }),
        measurement({ property: 'base-side-length' }),
        measurement({ condition: 'surviving' }),
      ],
    };
    expect(compareCandidate(m({}), existing)).toEqual([]);
  });

  it('is a duplicate when the values are exactly equal and neither states an uncertainty', () => {
    const [f] = compareCandidate(m({}), { ...none, measurements: [measurement({})] });
    expect(f).toMatchObject({ type: 'duplicate', recordSlug: 'synthetic-tower-height' });
  });

  it('tolerates floating-point noise from unit conversion', () => {
    // 328 ft is 99.9744 m; the product carries float noise.
    const value = 328 * 0.3048;
    const [f] = compareCandidate(m({ value }), {
      ...none,
      measurements: [measurement({ value: 99.9744 })],
    });
    expect(f.type).toBe('duplicate');
  });

  it('is a conflict when values differ and neither states an uncertainty', () => {
    const [f] = compareCandidate(m({ value: 100.1 }), {
      ...none,
      measurements: [measurement({})],
    });
    expect(f).toMatchObject({
      type: 'conflict',
      reason: '100.1 m vs 100 m (no stated uncertainty)',
    });
  });

  it('uses the larger stated uncertainty', () => {
    const existing = { ...none, measurements: [measurement({ uncertainty: 0.5 })] };
    expect(compareCandidate(m({ value: 100.5 }), existing)[0].type).toBe('duplicate');
    expect(compareCandidate(m({ value: 100.6 }), existing)[0].type).toBe('conflict');
    expect(compareCandidate(m({ value: 101, uncertainty: 1 }), existing)[0].type).toBe('duplicate');
    expect(compareCandidate(m({ value: 98.9, uncertainty: 1 }), existing)[0].type).toBe('conflict');
  });

  it('reports every matching record', () => {
    const existing = {
      ...none,
      measurements: [
        measurement({ slug: 'synthetic-a' }),
        measurement({ slug: 'synthetic-b', value: 90 }),
      ],
    };
    expect(compareCandidate(m({}), existing).map((f) => [f.recordSlug, f.type])).toEqual([
      ['synthetic-a', 'duplicate'],
      ['synthetic-b', 'conflict'],
    ]);
  });
});

describe('events', () => {
  it('is a duplicate with an overlapping range and a similar title', () => {
    const existing = { ...none, events: [event({})] };
    const [f] = compareCandidate(
      e({ title: 'The synthetic tower is built', start: fromBce(1995), end: fromBce(1995) }),
      existing
    );
    expect(f).toMatchObject({ type: 'duplicate', recordSlug: 'synthetic-tower-built' });
  });

  it('is a conflict when a similar event is dated differently', () => {
    const [f] = compareCandidate(e({ start: fromBce(2500), end: fromBce(2400) }), {
      ...none,
      events: [event({})],
    });
    expect(f).toMatchObject({
      type: 'conflict',
      reason: 'Different dates for a similar event: 2500 BCE to 2400 BCE vs 2000 BCE to 1990 BCE',
    });
  });

  it('treats touching ranges as overlapping', () => {
    const [f] = compareCandidate(e({ start: fromBce(1990), end: fromBce(1980) }), {
      ...none,
      events: [event({})],
    });
    expect(f.type).toBe('duplicate');
  });

  it('ignores dissimilar titles, other structures and other sites', () => {
    const existing = {
      ...none,
      events: [
        event({ title: 'Synthetic quarry opened' }),
        event({ structureSlug: 'synthetic-other' }),
        event({ structureSlug: null }),
        event({ siteSlug: 'synthetic-elsewhere' }),
      ],
    };
    expect(compareCandidate(e({}), existing)).toEqual([]);
  });
});

describe('claims', () => {
  it('is a duplicate when the normalized statements are equal', () => {
    const existing = { ...none, claims: [claim({})] };
    const candidate: CandidateCore = {
      kind: 'claim',
      payload: {
        siteSlug: 'synthetic-site',
        structureSlug: null,
        statement: '  the Synthetic Tower was built in one season ',
        basis: 'hypothesis',
        attributedTo: [],
      },
    };
    expect(compareCandidate(candidate, existing)).toEqual([
      {
        type: 'duplicate',
        recordKind: 'claim',
        recordSlug: 'synthetic-tower-claim',
        reason: 'Same statement',
      },
    ]);
  });

  it('does not match a different statement or another site', () => {
    const existing = { ...none, claims: [claim({}), claim({ siteSlug: 'synthetic-elsewhere' })] };
    const candidate: CandidateCore = {
      kind: 'claim',
      payload: {
        siteSlug: 'synthetic-site',
        structureSlug: null,
        statement: 'The synthetic tower was built in two seasons.',
        basis: 'hypothesis',
        attributedTo: [],
      },
    };
    expect(compareCandidate(candidate, existing)).toEqual([]);
  });
});

describe('labels', () => {
  const existing = { ...none, claims: [claim({})] };
  const label = (reception: 'unassessed' | 'minority') =>
    ({
      kind: 'label',
      payload: { claimSlug: 'synthetic-tower-claim', reception, basis: 'hypothesis' },
    }) as const;

  it('is a duplicate of the current labels', () => {
    expect(compareCandidate(label('unassessed'), existing)[0].type).toBe('duplicate');
  });

  it('is a conflict when it proposes different labels', () => {
    expect(compareCandidate(label('minority'), existing)[0]).toMatchObject({
      type: 'conflict',
      reason: 'Currently unassessed · hypothesis; proposed minority · hypothesis',
    });
  });

  it('finds nothing for an unknown claim', () => {
    expect(compareCandidate(label('minority'), none)).toEqual([]);
  });
});

describe('helpers', () => {
  it('normalizes case, punctuation, quotes, possessives and thousands separators', () => {
    expect(normalizeForCompare('The Tower’s height, ×43,200!')).toBe('the tower height 43200');
  });

  it('scores title similarity on content words', () => {
    expect(titleSimilarity('Reign of the synthetic king', 'Synthetic king, reign')).toBe(1);
    expect(titleSimilarity('Synthetic tower built', 'Synthetic quarry opened')).toBeCloseTo(1 / 3);
    expect(titleSimilarity('the of', 'Synthetic tower')).toBe(0);
  });

  it('matches titles that share enough stemmed words', () => {
    expect(
      similarTitles('Carving of the synthetic tower', 'Synthetic tower carved (one account)')
    ).toBe(true);
    expect(similarTitles('Reign of Alphking', 'Reign of Betaking')).toBe(false);
    expect(similarTitles('Synthetic tower built', 'Synthetic quarry opened')).toBe(false);
    expect(similarTitles('Flood', 'The flood')).toBe(true);
    expect(similarTitles('the', 'of the')).toBe(false);
  });
});
