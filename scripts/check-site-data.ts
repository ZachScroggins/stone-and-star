// Parity check: every SiteData method must return the same records from Neon as from
// the mock, for one site. Run after seeding; exits 1 on any difference.
//
//   npx tsx --env-file=.env.development.local scripts/check-site-data.ts [site-slug]
import { isDeepStrictEqual } from 'node:util';

import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';

import { mockSiteData } from '../lib/data/mock';
import { createNeonSiteData } from '../lib/data/neon-core';
import { getPanelData } from '../lib/data/panel';
import type { SiteData } from '../lib/data/types';
import * as schema from '../lib/db/schema';

const url = process.env.NEON_DATABASE_URL;
if (!url) {
  console.error('NEON_DATABASE_URL is not set. Pass --env-file=.env.development.local.');
  process.exit(1);
}
const siteSlug = process.argv[2] ?? 'giza';
const neonSiteData = createNeonSiteData(drizzle({ client: neon(url), schema }));

/**
 * Calls to compare: every method, plus lookups that must come back empty. The mock
 * supplies the slugs to ask about, so a record missing from Neon shows up as a diff.
 */
async function calls(data: SiteData): Promise<[string, () => Promise<unknown>][]> {
  const structures = await mockSiteData.listStructures(siteSlug);
  const claims = await mockSiteData.listClaims(siteSlug);
  const proponentSlugs = [...new Set(claims.flatMap((c) => c.proponentSlugs))];
  const allSources = [
    ...new Set([
      ...claims.flatMap((c) => c.sourceSlugs),
      ...(await mockSiteData.listTimeline(siteSlug)).flatMap((e) => [
        ...e.sourceSlugs,
        ...e.alternatives.flatMap((a) => (a.sourceSlug ? [a.sourceSlug] : [])),
      ]),
    ]),
  ];
  return [
    ['listSites()', () => data.listSites()],
    [`getSite(${siteSlug})`, () => data.getSite(siteSlug)],
    ['getSite(no-such-site)', () => data.getSite('no-such-site')],
    [`listStructures(${siteSlug})`, () => data.listStructures(siteSlug)],
    ...structures.map(
      (s) =>
        [`getMeasurements(${s.slug})`, () => data.getMeasurements(s.slug)] as [
          string,
          () => Promise<unknown>,
        ]
    ),
    ['getMeasurements(no-such-structure)', () => data.getMeasurements('no-such-structure')],
    [`listAnchors(${siteSlug})`, () => data.listAnchors(siteSlug)],
    [`listClaims(${siteSlug})`, () => data.listClaims(siteSlug)],
    [`listQuestions(${siteSlug})`, () => data.listQuestions(siteSlug)],
    // Reversed, with an unknown slug: results follow the authored order, not the argument's.
    ['listProponents(all, reversed)', () => data.listProponents([...proponentSlugs].reverse())],
    ['listProponents(unknown)', () => data.listProponents(['no-such-proponent'])],
    ['listProponents([])', () => data.listProponents([])],
    [
      'listSources(all, reversed)',
      () => data.listSources([...allSources, 'no-such-source'].reverse()),
    ],
    ['listSources([])', () => data.listSources([])],
    [`listTimeline(${siteSlug})`, () => data.listTimeline(siteSlug)],
    [`listAlignments(${siteSlug})`, () => data.listAlignments(siteSlug)],
    ['listReferenceQuantities()', () => data.listReferenceQuantities()],
    [`listPatterns(${siteSlug})`, () => data.listPatterns(siteSlug)],
    [`getPanelData(${siteSlug})`, () => getPanelData(data, siteSlug)],
  ];
}

/** First path where two values differ, for a readable failure. */
function firstDifference(a: unknown, b: unknown, path = ''): string | null {
  if (isDeepStrictEqual(a, b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      const d = firstDifference(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
        `${path}.${k}`
      );
      if (d) return d;
    }
    // Same values, different key presence (e.g. `undefined` vs absent).
    return `${path}: keys differ (${Object.keys(a).join(',')} vs ${Object.keys(b).join(',')})`;
  }
  return `${path || '(root)'}: mock ${JSON.stringify(a)} vs neon ${JSON.stringify(b)}`;
}

async function main() {
  const mockCalls = await calls(mockSiteData);
  const neonCalls = await calls(neonSiteData);
  let failures = 0;
  let records = 0;
  for (const [i, [name, fromMock]] of mockCalls.entries()) {
    const [expected, actual] = await Promise.all([fromMock(), neonCalls[i][1]()]);
    const diff = firstDifference(expected, actual);
    const count = Array.isArray(expected) ? expected.length : expected === null ? 0 : 1;
    records += count;
    if (diff) {
      failures++;
      console.error(`DIFF  ${name}  ${diff}`);
    } else {
      console.log(`ok    ${name}  (${count})`);
    }
  }
  if (failures > 0) {
    console.error(`\n${failures} of ${mockCalls.length} calls differ between mock and Neon.`);
    process.exitCode = 1;
  } else {
    console.log(`\nAll ${mockCalls.length} calls match (${records} records compared).`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
