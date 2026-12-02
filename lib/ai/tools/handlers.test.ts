import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  CalculateRatioInput,
  CalculateRatioOutput,
  GetMeasurementOutput,
  SearchEvidenceInput,
  SearchEvidenceOutput,
  UpdateSceneOutput,
} from '@/lib/contracts/tools';
import { mockSiteData } from '@/lib/data/mock';

import {
  calculateRatio,
  getMeasurement,
  scoreRecord,
  searchEvidence,
  tokenize,
  updateScene,
} from './handlers';

const ctx = { data: mockSiteData, siteSlug: 'giza' };
const search = (query: string, extra: Partial<SearchArgs> = {}) =>
  searchEvidence(SearchEvidenceInput.parse({ query, ...extra }), ctx);
type SearchArgs = z.input<typeof SearchEvidenceInput>;

describe('tokenize', () => {
  it('drops stopwords, accents and plural -s', () => {
    expect(tokenize('How old is the Sphinx? Pyramids, Göbekli!')).toEqual([
      'old',
      'sphinx',
      'pyramid',
      'gobekli',
    ]);
    expect(tokenize('glass')).toEqual(['glass']);
  });

  it('scores distinct words, with a bonus for the title', () => {
    const item = { tokens: new Set(['sphinx', 'age']), titleTokens: new Set(['sphinx']) };
    expect(scoreRecord(item, ['sphinx', 'sphinx'])).toBe(1.5);
    expect(scoreRecord(item, ['khufu'])).toBe(0);
  });
});

describe('searchEvidence', () => {
  it('finds both sides of a contested question, with sources', async () => {
    const r = SearchEvidenceOutput.parse(await search('how old is the sphinx'));
    const slugs = r.results.map((x) => x.slug);
    expect(slugs).toContain('how-old-is-the-sphinx');
    expect(slugs).toContain('sphinx-carved-under-khafre');
    expect(slugs).toContain('sphinx-carved-much-earlier');
    const sides = r.results.filter((x) => x.kind === 'claim').map((x) => x.side);
    expect(sides).toEqual(expect.arrayContaining(['mainstream', 'alternative']));
    expect(r.sources.map((s) => s.slug)).toContain('schoch-forgotten-civilization');
  });

  it('passes on that the records are placeholders', async () => {
    const r = await search('sphinx');
    expect(r.results.every((x) => x.unverified)).toBe(true);
    expect(r.notes.join(' ')).toMatch(/placeholder/);
    expect(r.notes.join(' ')).toMatch(/never quote/);
  });

  it('filters by kind and respects the limit', async () => {
    const r = await search('great pyramid', { kinds: ['measurement'], limit: 2 });
    expect(r.results).toHaveLength(2);
    expect(r.results.every((x) => x.kind === 'measurement')).toBe(true);
  });

  it('searches proponents, alignments and patterns', async () => {
    expect((await search('Schoch')).results.some((x) => x.kind === 'proponent')).toBe(true);
    expect((await search('Thuban shaft')).results.some((x) => x.kind === 'alignment')).toBe(true);
    expect((await search('43200 polar radius')).results.some((x) => x.kind === 'pattern')).toBe(
      true
    );
  });

  it('says so when nothing matches', async () => {
    const r = await search('stonehenge bluestones');
    expect(r.results).toEqual([]);
    expect(r.notes[0]).toMatch(/no record/);
  });
});

describe('getMeasurement', () => {
  it('returns stored measurements for a structure', async () => {
    const r = GetMeasurementOutput.parse(
      await getMeasurement({ structure: 'great-pyramid', property: 'height' }, ctx)
    );
    expect(r.structure?.name).toBe('Great Pyramid');
    const asBuilt = r.measurements.find((m) => m.condition === 'as_built');
    expect(asBuilt?.value).toBe(146.6);
    expect(asBuilt?.unit).toBe('m');
  });

  it('derives lengths it does not store', async () => {
    const r = await getMeasurement(
      { structure: 'great-pyramid', property: 'perimeter', condition: 'as_built' },
      ctx
    );
    expect(r.measurements).toHaveLength(1);
    expect(r.measurements[0].derived).toBe(true);
    expect(r.measurements[0].value).toBeCloseTo(921.2, 6);
    expect(r.notes.join(' ')).toMatch(/square base/);
  });

  it('finds a structure by name and explains a miss', async () => {
    expect((await getMeasurement({ structure: 'khafre' }, ctx)).structure?.slug).toBe(
      'khafre-pyramid'
    );
    const miss = await getMeasurement({ structure: 'stonehenge' }, ctx);
    expect(miss.structure).toBeNull();
    expect(miss.notes[0]).toMatch(/great-pyramid/);
  });
});

describe('calculateRatio', () => {
  const polar = {
    numerator: { kind: 'reference', slug: 'earth-polar-radius' },
    denominator: {
      kind: 'length',
      structureSlug: 'great-pyramid',
      length: 'height',
      condition: 'as_built',
    },
  } as const;

  it('divides and labels the terms', async () => {
    const r = CalculateRatioOutput.parse(
      await calculateRatio(CalculateRatioInput.parse(polar), ctx)
    );
    expect(r.ok).toBe(true);
    expect(r.value).toBeCloseTo(6_356_752.314 / 146.6, 6);
    expect(r.denominator.label).toBe('Great Pyramid height (as built)');
    expect(r.target).toBeNull();
  });

  it('tests a target both ways: named in advance, and in a full search', async () => {
    const r = await calculateRatio({ ...polar, target: 43_200 }, ctx);
    expect(r.target?.offset).toBeCloseTo(0.00373, 5);
    expect(r.target?.chanceIfNamedInAdvance).toBeLessThan(0.004);
    expect(r.target?.chanceInFullSearch).toBeGreaterThan(0.3);
    expect(r.target?.candidatesSearched).toBe(134);
    expect(r.assumptions.join(' ')).toMatch(/Benford/);
  });

  it('reports a missing term instead of guessing', async () => {
    const r = await calculateRatio(
      {
        ...polar,
        denominator: { ...polar.denominator, length: 'perimeter', condition: 'surviving' },
      },
      ctx
    );
    expect(r.ok).toBe(false);
    expect(r.value).toBeNull();
    expect(r.notes[0]).toMatch(/perimeter/);
  });
});

describe('updateScene', () => {
  it('passes valid actions and maps a structure to its centre anchor', async () => {
    const r = UpdateSceneOutput.parse(
      await updateScene(
        {
          actions: [
            { type: 'focusCamera', anchor: 'great-pyramid' },
            { type: 'highlight', targets: ['great-sphinx'] },
            { type: 'setEpoch', year: -2560 },
            { type: 'openExplorer', pattern: 'height-times-43200-polar-radius' },
          ],
        },
        ctx
      )
    );
    expect(r.rejected).toEqual([]);
    expect(r.applied[0]).toEqual({ type: 'focusCamera', anchor: 'great-pyramid-center' });
    expect(r.applied).toHaveLength(4);
  });

  it('opens a panel the guide names at phone size unless it gives one', async () => {
    const r = await updateScene(
      {
        actions: [
          { type: 'openPanel', tab: 'sky' },
          { type: 'openPanel', tab: 'facts', size: 'full' },
        ],
      },
      ctx
    );
    expect(r.applied).toEqual([
      { type: 'openPanel', tab: 'sky', size: 'phone' },
      { type: 'openPanel', tab: 'facts', size: 'full' },
    ]);
  });

  it('rejects slugs the site does not have', async () => {
    const r = await updateScene(
      {
        actions: [
          { type: 'focusCamera', anchor: 'atlantis' },
          { type: 'highlight', targets: ['great-pyramid', 'atlantis'] },
          { type: 'openExplorer', pattern: 'made-up' },
          { type: 'setExplorer', settings: { references: ['speed-of-light'] } },
        ],
      },
      ctx
    );
    expect(r.applied).toEqual([]);
    expect(r.rejected).toHaveLength(4);
    expect(r.rejected[1].reason).toMatch(/atlantis/);
  });
});
