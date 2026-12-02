// Seed the content tables from the mock data (lib/data/mock), in one transaction.
//
//   npx tsx --env-file=.env.development.local scripts/seed-content.ts
//
// Idempotent: records upsert by slug (links by their key), and a row is rewritten
// only when a value differs, so a second run reports every row unchanged. Records
// are never deleted (public tables will also hold promoted, reviewed data); only the
// links of the claims and events seeded here are pruned to match the mock.
// Every record is parsed through its Zod contract first (mockRecords) and keeps its
// `unverified` flag. Apply the migrations first (npm run db:migrate). For production
// the owner runs it with --env-file=.env.local --production after migrating.
import { Pool } from '@neondatabase/serverless';
import { and, eq, getTableColumns, inArray, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/neon-serverless';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

import { MEASUREMENT_PROPERTIES } from '../lib/contracts/site';
import { mockRecords as m } from '../lib/data/mock';
import * as t from '../lib/db/schema';
import { assertWritableDatabase } from '../lib/db/target';

const envUrl = process.env.NEON_DATABASE_URL_UNPOOLED ?? process.env.NEON_DATABASE_URL;
if (!envUrl) {
  console.error('NEON_DATABASE_URL is not set. Pass --env-file=.env.development.local.');
  process.exit(1);
}

assertWritableDatabase();
const url: string = envUrl;
const pool = new Pool({ connectionString: url });
const db = drizzle({ client: pool, schema: t });
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface Counts {
  inserted: number;
  updated: number;
  unchanged: number;
  removed: number;
}
const report = new Map<string, Counts>();
const tally = (label: string, c: Partial<Counts>) => {
  const r = report.get(label) ?? { inserted: 0, updated: 0, unchanged: 0, removed: 0 };
  for (const k of Object.keys(c) as (keyof Counts)[]) r[k] += c[k] ?? 0;
  report.set(label, r);
};

/**
 * Insert rows, or update the existing row with the same key when any value differs.
 * Every row must carry every column it sets (nulls included), so updates clear
 * fields the mock no longer has.
 */
async function upsert<T extends PgTable>(
  tx: Tx,
  label: string,
  table: T,
  rows: T['$inferInsert'][],
  target: PgColumn[]
) {
  if (rows.length === 0) return;
  const columns = getTableColumns(table) as Record<string, PgColumn>;
  const keys = new Set(target.map((c) => c.name));
  const changing = Object.keys(rows[0]).filter((k) => !keys.has(columns[k].name));
  const excluded = (k: string) => sql`excluded.${sql.identifier(columns[k].name)}`;
  const set: Record<string, SQL> = Object.fromEntries(changing.map((k) => [k, excluded(k)]));
  if ('updatedAt' in columns) set.updatedAt = sql`now()`;
  const setWhere = or(...changing.map((k) => sql`${columns[k]} IS DISTINCT FROM ${excluded(k)}`));

  // xmax is 0 on a freshly inserted row; rows whose values all match aren't returned.
  const written = await tx
    .insert(table as PgTable)
    .values(rows as never)
    .onConflictDoUpdate({ target, set, setWhere })
    .returning({ inserted: sql<boolean>`(xmax = 0)` });
  const inserted = written.filter((w) => w.inserted).length;
  tally(label, {
    inserted,
    updated: written.length - inserted,
    unchanged: rows.length - written.length,
  });
}

/** slug → id for a content table, after its upsert. */
async function ids(
  tx: Tx,
  table:
    | typeof t.sites
    | typeof t.structures
    | typeof t.claims
    | typeof t.questions
    | typeof t.proponents
    | typeof t.sources
    | typeof t.timelineEvents
) {
  const rows = await tx.select({ id: table.id, slug: table.slug }).from(table);
  const map = new Map(rows.map((r) => [r.slug, r.id]));
  return (slug: string, from: string) => {
    const id = map.get(slug);
    if (!id) throw new Error(`${from} points at ${slug}, which isn't in the database`);
    return id;
  };
}
const maybe = <T>(slug: string | null, resolve: (slug: string) => T) =>
  slug === null ? null : resolve(slug);

const provenance = (
  r: { unverified: boolean; evidenceIds: string[]; note?: string },
  position: number
) => ({
  position,
  unverified: r.unverified,
  evidenceIds: r.evidenceIds,
  note: r.note ?? null,
});

/** Keep only the links listed for each owner; returns nothing, tallies removals. */
async function pruneLinks(
  tx: Tx,
  label: string,
  table: typeof t.claimProponents | typeof t.claimSources | typeof t.timelineEventSources,
  owner: PgColumn,
  target: PgColumn,
  wanted: Map<string, string[]>
) {
  for (const [ownerId, targetIds] of wanted) {
    const removed = await tx
      .delete(table)
      .where(
        and(eq(owner, ownerId), targetIds.length > 0 ? notInArray(target, targetIds) : undefined)
      )
      .returning();
    tally(label, { removed: removed.length });
  }
}

async function seed(tx: Tx) {
  // Every evidence ID a record cites must exist (Postgres can't key an array).
  const cited = [
    ...m.sites,
    ...m.structures,
    ...m.measurements,
    ...m.anchors,
    ...m.sources,
    ...m.proponents,
    ...m.questions,
    ...m.claims,
    ...m.timeline,
    ...m.alignments,
    ...m.references,
    ...m.patterns,
  ].flatMap((r) => r.evidenceIds);
  if (cited.length > 0) {
    const found = await tx
      .select({ slug: t.evidence.slug })
      .from(t.evidence)
      .where(inArray(t.evidence.slug, cited));
    const missing = cited.filter((s) => !found.some((f) => f.slug === s));
    if (missing.length > 0) throw new Error(`Unknown evidence IDs: ${missing.join(', ')}`);
  }

  await upsert(
    tx,
    'measurement_properties',
    t.measurementProperties,
    Object.entries(MEASUREMENT_PROPERTIES).map(([key, p]) => ({
      key,
      label: p.label,
      unit: p.unit,
    })),
    [t.measurementProperties.key]
  );

  await upsert(
    tx,
    'sites',
    t.sites,
    m.sites.map((s, i) => ({
      slug: s.slug,
      ...provenance(s, i),
      name: s.name,
      region: s.region,
      lat: s.coordinates.lat,
      lon: s.coordinates.lon,
      elevationM: s.coordinates.elevationM ?? null,
      summary: s.summary,
      theme: s.theme,
    })),
    [t.sites.slug]
  );
  const site = await ids(tx, t.sites);

  // Parents before children: one upsert per depth, so every parent ID exists.
  const depth = (slug: string): number => {
    const s = m.structures.find((x) => x.slug === slug);
    return s?.parentSlug ? 1 + depth(s.parentSlug) : 0;
  };
  const maxDepth = Math.max(0, ...m.structures.map((s) => depth(s.slug)));
  for (let level = 0; level <= maxDepth; level++) {
    const parents = await ids(tx, t.structures);
    await upsert(
      tx,
      'structures',
      t.structures,
      m.structures.flatMap((s, i) =>
        depth(s.slug) === level
          ? [
              {
                slug: s.slug,
                ...provenance(s, i),
                siteId: site(s.siteSlug, `Structure ${s.slug}`),
                parentId: maybe(s.parentSlug, (p) => parents(p, `Structure ${s.slug}`)),
                name: s.name,
                kind: s.kind,
                summary: s.summary ?? null,
              },
            ]
          : []
      ),
      [t.structures.slug]
    );
  }
  const structure = await ids(tx, t.structures);

  await upsert(
    tx,
    'anchors',
    t.anchors,
    m.anchors.map((a, i) => ({
      slug: a.slug,
      ...provenance(a, i),
      siteId: site(a.siteSlug, `Anchor ${a.slug}`),
      structureId: maybe(a.structureSlug, (s) => structure(s, `Anchor ${a.slug}`)),
      name: a.name,
      kind: a.kind,
      lat: a.lat,
      lon: a.lon,
      elevationM: a.elevationM ?? null,
    })),
    [t.anchors.slug]
  );

  await upsert(
    tx,
    'measurements',
    t.measurements,
    m.measurements.map((x, i) => ({
      slug: x.slug,
      ...provenance(x, i),
      structureId: structure(x.structureSlug, `Measurement ${x.slug}`),
      property: x.property,
      condition: x.condition,
      value: x.value,
      uncertainty: x.uncertainty ?? null,
      method: x.method ?? null,
      preferred: x.preferred,
    })),
    [t.measurements.slug]
  );

  await upsert(
    tx,
    'sources',
    t.sources,
    m.sources.map((s, i) => ({
      slug: s.slug,
      ...provenance(s, i),
      title: s.title,
      authors: s.authors,
      publisher: s.publisher ?? null,
      url: s.url ?? null,
      year: s.year ?? null,
      type: s.type,
    })),
    [t.sources.slug]
  );
  const source = await ids(tx, t.sources);

  await upsert(
    tx,
    'reference_quantities',
    t.referenceQuantities,
    m.references.map((r, i) => ({
      slug: r.slug,
      ...provenance(r, i),
      name: r.name,
      value: r.value,
      definition: r.definition,
    })),
    [t.referenceQuantities.slug]
  );

  await upsert(
    tx,
    'timeline_events',
    t.timelineEvents,
    m.timeline.map((e, i) => ({
      slug: e.slug,
      ...provenance(e, i),
      siteId: site(e.siteSlug, `Timeline event ${e.slug}`),
      structureId: maybe(e.structureSlug, (s) => structure(s, `Timeline event ${e.slug}`)),
      title: e.title,
      startYear: e.start,
      endYear: e.end,
      precision: e.precision,
      passage: e.passage ?? null,
      alternatives: e.alternatives.map((a) => {
        if (a.sourceSlug) source(a.sourceSlug, `Timeline event ${e.slug}`);
        return a;
      }),
    })),
    [t.timelineEvents.slug]
  );
  const event = await ids(tx, t.timelineEvents);
  const eventLinks = new Map(
    m.timeline.map((e) => [
      event(e.slug, 'Seed'),
      e.sourceSlugs.map((s) => source(s, `Timeline event ${e.slug}`)),
    ])
  );
  await pruneLinks(
    tx,
    'timeline_event_sources',
    t.timelineEventSources,
    t.timelineEventSources.eventId,
    t.timelineEventSources.sourceId,
    eventLinks
  );
  await upsert(
    tx,
    'timeline_event_sources',
    t.timelineEventSources,
    [...eventLinks].flatMap(([eventId, sourceIds]) =>
      sourceIds.map((sourceId, position) => ({ eventId, sourceId, position }))
    ),
    [t.timelineEventSources.eventId, t.timelineEventSources.sourceId]
  );

  await upsert(
    tx,
    'questions',
    t.questions,
    m.questions.map((q, i) => ({
      slug: q.slug,
      ...provenance(q, i),
      siteId: site(q.siteSlug, `Question ${q.slug}`),
      title: q.title,
      agreements: q.agreements,
      differences: q.differences,
      whatWouldSettleIt: q.whatWouldSettleIt,
    })),
    [t.questions.slug]
  );
  const question = await ids(tx, t.questions);

  await upsert(
    tx,
    'proponents',
    t.proponents,
    m.proponents.map((p, i) => ({
      slug: p.slug,
      ...provenance(p, i),
      name: p.name,
      kind: p.kind,
      description: p.description,
    })),
    [t.proponents.slug]
  );
  const proponent = await ids(tx, t.proponents);

  await upsert(
    tx,
    'claims',
    t.claims,
    m.claims.map((c, i) => ({
      slug: c.slug,
      ...provenance(c, i),
      siteId: site(c.siteSlug, `Claim ${c.slug}`),
      structureId: maybe(c.structureSlug, (s) => structure(s, `Claim ${c.slug}`)),
      questionId: maybe(c.questionSlug, (q) => question(q, `Claim ${c.slug}`)),
      side: c.side,
      statement: c.statement,
      reception: c.reception,
      basis: c.basis,
      heldBy: c.heldBy ?? null,
      evidenceCited: c.evidenceCited,
      limits: c.limits,
    })),
    [t.claims.slug]
  );
  const claim = await ids(tx, t.claims);

  const proponentLinks = new Map(
    m.claims.map((c) => [
      claim(c.slug, 'Seed'),
      c.proponentSlugs.map((p) => proponent(p, `Claim ${c.slug}`)),
    ])
  );
  await pruneLinks(
    tx,
    'claim_proponents',
    t.claimProponents,
    t.claimProponents.claimId,
    t.claimProponents.proponentId,
    proponentLinks
  );
  await upsert(
    tx,
    'claim_proponents',
    t.claimProponents,
    [...proponentLinks].flatMap(([claimId, proponentIds]) =>
      proponentIds.map((proponentId, position) => ({ claimId, proponentId, position }))
    ),
    [t.claimProponents.claimId, t.claimProponents.proponentId]
  );

  const sourceLinks = new Map(
    m.claims.map((c) => [
      claim(c.slug, 'Seed'),
      c.sourceSlugs.map((s) => source(s, `Claim ${c.slug}`)),
    ])
  );
  await pruneLinks(
    tx,
    'claim_sources',
    t.claimSources,
    t.claimSources.claimId,
    t.claimSources.sourceId,
    sourceLinks
  );
  await upsert(
    tx,
    'claim_sources',
    t.claimSources,
    [...sourceLinks].flatMap(([claimId, sourceIds]) =>
      sourceIds.map((sourceId, position) => ({ claimId, sourceId, position }))
    ),
    [t.claimSources.claimId, t.claimSources.sourceId]
  );

  await upsert(
    tx,
    'alignment_hypotheses',
    t.alignmentHypotheses,
    m.alignments.map((a, i) => ({
      slug: a.slug,
      ...provenance(a, i),
      siteId: site(a.siteSlug, `Alignment ${a.slug}`),
      structureId: structure(a.structureSlug, `Alignment ${a.slug}`),
      claimId: maybe(a.claimSlug, (c) => claim(c, `Alignment ${a.slug}`)),
      title: a.title,
      axisLabel: a.axisLabel,
      kind: a.kind,
      meridian: a.meridian ?? null,
      axisDeg: a.axisDeg,
      axisUncertaintyDeg: a.axisUncertaintyDeg,
      targetKey: a.targetKey,
      targetName: a.targetName,
      epochStart: a.epochStart,
      epochEnd: a.epochEnd,
    })),
    [t.alignmentHypotheses.slug]
  );

  // Pattern terms are jsonb; check their slugs here, since no foreign key can.
  const references = new Set(m.references.map((r) => r.slug));
  await upsert(
    tx,
    'numerical_patterns',
    t.numericalPatterns,
    m.patterns.map((p, i) => {
      for (const term of [p.numerator, p.denominator]) {
        if (term.kind === 'length') structure(term.structureSlug, `Pattern ${p.slug}`);
        else if (!references.has(term.slug)) {
          throw new Error(`Pattern ${p.slug} points at unknown reference quantity ${term.slug}`);
        }
      }
      return {
        slug: p.slug,
        ...provenance(p, i),
        siteId: site(p.siteSlug, `Pattern ${p.slug}`),
        claimId: maybe(p.claimSlug, (c) => claim(c, `Pattern ${p.slug}`)),
        title: p.title,
        numerator: p.numerator,
        denominator: p.denominator,
        target: p.target,
      };
    }),
    [t.numericalPatterns.slug]
  );
}

async function main() {
  console.log(`Seeding content into ${new URL(url).host} ...`);
  await db.transaction(seed);
  console.table(Object.fromEntries(report));
  const changed = [...report.values()].reduce((n, c) => n + c.inserted + c.updated + c.removed, 0);
  console.log(
    changed === 0
      ? 'Nothing changed: the database already matches the mock.'
      : `${changed} rows changed.`
  );
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
