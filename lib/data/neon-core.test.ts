import { describe, expect, it } from 'vitest';

import {
  optional,
  toAlignment,
  toClaim,
  toMeasurement,
  toSite,
  toTimelineEvent,
} from './neon-core';

// SYNTHETIC FIXTURES. These rows are made up to exercise the row → contract mappers;
// they describe no real place, measurement or claim, never touch a database, and must
// never be seeded. Every slug starts with `synthetic-` and every record is unverified.

const NOTE = 'Synthetic test fixture, not real data.';
const base = {
  id: '00000000-0000-4000-8000-000000000001',
  position: 0,
  unverified: true,
  note: NOTE,
  evidenceIds: [],
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

const siteRow = {
  ...base,
  slug: 'synthetic-site',
  name: 'Synthetic site',
  region: 'Nowhere',
  lat: 1.5,
  lon: -2.5,
  elevationM: null,
  summary: 'A made-up site for tests.',
  theme: 'neutral',
};

describe('optional', () => {
  it('drops null and undefined but keeps falsy values', () => {
    expect(optional({ a: null, b: undefined, c: 0, d: '', e: false })).toEqual({
      c: 0,
      d: '',
      e: false,
    });
  });
});

describe('row mappers (synthetic rows)', () => {
  it('turns SQL NULLs into absent optional keys', () => {
    const site = toSite(siteRow);
    expect(site.coordinates).toStrictEqual({ lat: 1.5, lon: -2.5 });
    expect('elevationM' in site.coordinates).toBe(false);
    expect(site.note).toBe(NOTE);
    expect(toSite({ ...siteRow, note: null })).not.toHaveProperty('note');
  });

  it('keeps nullable slugs as null', () => {
    const claim = toClaim({
      ...base,
      slug: 'synthetic-claim',
      siteId: base.id,
      structureId: null,
      questionId: null,
      side: null,
      statement: 'A made-up statement.',
      reception: 'unassessed',
      basis: 'hypothesis',
      heldBy: null,
      evidenceCited: [],
      limits: [],
      siteSlug: 'synthetic-site',
      structureSlug: null,
      questionSlug: null,
      proponentSlugs: ['synthetic-person'],
      sourceSlugs: [],
    });
    expect(claim.structureSlug).toBeNull();
    expect(claim.questionSlug).toBeNull();
    expect(claim.proponentSlugs).toEqual(['synthetic-person']);
    expect(claim).not.toHaveProperty('heldBy');
  });

  it('maps year columns and parses jsonb alternatives through the contract', () => {
    const event = toTimelineEvent({
      ...base,
      slug: 'synthetic-event',
      siteId: base.id,
      structureId: null,
      title: 'Made-up event',
      startYear: -100,
      endYear: -50,
      precision: 'century',
      passage: null,
      alternatives: [{ start: -200, end: -150, precision: 'approximate', label: 'Made-up dating' }],
      siteSlug: 'synthetic-site',
      structureSlug: null,
      sourceSlugs: [],
    });
    expect([event.start, event.end]).toEqual([-100, -50]);
    expect(event.alternatives).toHaveLength(1);
    expect(event).not.toHaveProperty('passage');
  });

  it('omits a null meridian', () => {
    const alignment = toAlignment({
      ...base,
      slug: 'synthetic-alignment',
      siteId: base.id,
      structureId: base.id,
      claimId: null,
      title: 'Made-up alignment',
      axisLabel: 'Made-up axis',
      kind: 'rising',
      meridian: null,
      axisDeg: 90,
      axisUncertaintyDeg: 1,
      targetKey: 'sun:synthetic',
      targetName: 'Made-up target',
      epochStart: -10,
      epochEnd: 10,
      siteSlug: 'synthetic-site',
      structureSlug: 'synthetic-structure',
      claimSlug: null,
    });
    expect(alignment).not.toHaveProperty('meridian');
  });

  it('rejects rows that break a contract', () => {
    expect(() => toSite({ ...siteRow, theme: 'not-a-theme' })).toThrow();
    // A verified record must cite evidence (the contracts' rule, mirrored by a CHECK).
    expect(() => toSite({ ...siteRow, unverified: false })).toThrow(/evidence/);
    expect(() =>
      toMeasurement({
        ...base,
        slug: 'synthetic-measurement',
        structureId: base.id,
        property: 'not-a-property',
        condition: 'as_built',
        value: 1,
        uncertainty: null,
        method: null,
        preferred: false,
        structureSlug: 'synthetic-structure',
      })
    ).toThrow();
  });
});
