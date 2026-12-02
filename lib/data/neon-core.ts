import { asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import {
  alias,
  type AnyPgColumn,
  type PgDatabase,
  type PgQueryResultHKT,
} from 'drizzle-orm/pg-core';
import type { z } from 'zod';

import { AlignmentHypothesis, ReferenceQuantity } from '@/lib/contracts/alignment';
import { Claim, Proponent, Question, Source } from '@/lib/contracts/claims';
import { NumericalPattern } from '@/lib/contracts/coincidence';
import { Anchor, Measurement, Site, Structure } from '@/lib/contracts/site';
import { TimelineEvent } from '@/lib/contracts/timeline';
import * as t from '@/lib/db/schema';

import type { SiteData } from './types';

// SiteData over the Neon content tables. Every row is parsed back through its Zod
// contract, so the app sees exactly the shapes the mock serves (scripts/
// check-site-data.ts proves it). No `server-only` and no Next caching here, so the
// seed and parity scripts can use it; lib/data/neon.ts adds 'use cache' for the app.

/** Any Drizzle Postgres database (neon-http in the app, either Neon driver in scripts). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ContentDb = PgDatabase<PgQueryResultHKT, any>;

/** Optional contract fields: SQL NULL becomes an absent key (not `null` or `undefined`). */
export function optional<T extends Record<string, unknown>>(
  fields: T
): { [K in keyof T]?: NonNullable<T[K]> } {
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== null && v !== undefined)
  ) as { [K in keyof T]?: NonNullable<T[K]> };
}

type Provenanced = { unverified: boolean; evidenceIds: string[]; note: string | null };
const provenance = (row: Provenanced) => ({
  unverified: row.unverified,
  evidenceIds: row.evidenceIds,
  ...optional({ note: row.note }),
});

// Row → contract mappers. Pure, so tests can feed them synthetic rows.

export function toSite(row: typeof t.sites.$inferSelect): Site {
  return Site.parse({
    slug: row.slug,
    name: row.name,
    region: row.region,
    coordinates: { lat: row.lat, lon: row.lon, ...optional({ elevationM: row.elevationM }) },
    summary: row.summary,
    theme: row.theme as Site['theme'],
    ...provenance(row),
  } satisfies z.input<typeof Site>);
}

export function toStructure(
  row: typeof t.structures.$inferSelect & { siteSlug: string; parentSlug: string | null }
): Structure {
  return Structure.parse({
    slug: row.slug,
    siteSlug: row.siteSlug,
    parentSlug: row.parentSlug,
    name: row.name,
    kind: row.kind,
    ...optional({ summary: row.summary }),
    ...provenance(row),
  } satisfies z.input<typeof Structure>);
}

export function toAnchor(
  row: typeof t.anchors.$inferSelect & { siteSlug: string; structureSlug: string | null }
): Anchor {
  return Anchor.parse({
    slug: row.slug,
    siteSlug: row.siteSlug,
    structureSlug: row.structureSlug,
    name: row.name,
    kind: row.kind as Anchor['kind'],
    lat: row.lat,
    lon: row.lon,
    ...optional({ elevationM: row.elevationM }),
    ...provenance(row),
  } satisfies z.input<typeof Anchor>);
}

export function toMeasurement(
  row: typeof t.measurements.$inferSelect & { structureSlug: string }
): Measurement {
  return Measurement.parse({
    slug: row.slug,
    structureSlug: row.structureSlug,
    property: row.property as Measurement['property'],
    condition: row.condition as Measurement['condition'],
    value: row.value,
    ...optional({ uncertainty: row.uncertainty, method: row.method }),
    preferred: row.preferred,
    ...provenance(row),
  } satisfies z.input<typeof Measurement>);
}

export function toSource(row: typeof t.sources.$inferSelect): Source {
  return Source.parse({
    slug: row.slug,
    title: row.title,
    authors: row.authors,
    ...optional({ publisher: row.publisher, url: row.url, year: row.year }),
    type: row.type as Source['type'],
    ...provenance(row),
  } satisfies z.input<typeof Source>);
}

export function toProponent(row: typeof t.proponents.$inferSelect): Proponent {
  return Proponent.parse({
    slug: row.slug,
    name: row.name,
    kind: row.kind as Proponent['kind'],
    description: row.description,
    ...provenance(row),
  } satisfies z.input<typeof Proponent>);
}

export function toQuestion(row: typeof t.questions.$inferSelect & { siteSlug: string }): Question {
  return Question.parse({
    slug: row.slug,
    siteSlug: row.siteSlug,
    title: row.title,
    agreements: row.agreements,
    differences: row.differences,
    whatWouldSettleIt: row.whatWouldSettleIt,
    ...provenance(row),
  } satisfies z.input<typeof Question>);
}

export function toClaim(
  row: typeof t.claims.$inferSelect & {
    siteSlug: string;
    structureSlug: string | null;
    questionSlug: string | null;
    proponentSlugs: string[];
    sourceSlugs: string[];
  }
): Claim {
  return Claim.parse({
    slug: row.slug,
    siteSlug: row.siteSlug,
    structureSlug: row.structureSlug,
    questionSlug: row.questionSlug,
    side: row.side as Claim['side'],
    statement: row.statement,
    reception: row.reception as Claim['reception'],
    basis: row.basis as Claim['basis'],
    proponentSlugs: row.proponentSlugs,
    ...optional({ heldBy: row.heldBy }),
    evidenceCited: row.evidenceCited,
    limits: row.limits,
    sourceSlugs: row.sourceSlugs,
    ...provenance(row),
  } satisfies z.input<typeof Claim>);
}

export function toTimelineEvent(
  row: typeof t.timelineEvents.$inferSelect & {
    siteSlug: string;
    structureSlug: string | null;
    sourceSlugs: string[];
  }
): TimelineEvent {
  return TimelineEvent.parse({
    slug: row.slug,
    siteSlug: row.siteSlug,
    structureSlug: row.structureSlug,
    title: row.title,
    start: row.startYear,
    end: row.endYear,
    precision: row.precision as TimelineEvent['precision'],
    ...optional({ passage: row.passage }),
    sourceSlugs: row.sourceSlugs,
    alternatives: row.alternatives,
    ...provenance(row),
  } satisfies z.input<typeof TimelineEvent>);
}

export function toAlignment(
  row: typeof t.alignmentHypotheses.$inferSelect & {
    siteSlug: string;
    structureSlug: string;
    claimSlug: string | null;
  }
): AlignmentHypothesis {
  return AlignmentHypothesis.parse({
    slug: row.slug,
    siteSlug: row.siteSlug,
    structureSlug: row.structureSlug,
    title: row.title,
    axisLabel: row.axisLabel,
    kind: row.kind as AlignmentHypothesis['kind'],
    ...optional({ meridian: row.meridian as AlignmentHypothesis['meridian'] | null }),
    axisDeg: row.axisDeg,
    axisUncertaintyDeg: row.axisUncertaintyDeg,
    targetKey: row.targetKey,
    targetName: row.targetName,
    epochStart: row.epochStart,
    epochEnd: row.epochEnd,
    claimSlug: row.claimSlug,
    ...provenance(row),
  } satisfies z.input<typeof AlignmentHypothesis>);
}

export function toReferenceQuantity(
  row: typeof t.referenceQuantities.$inferSelect
): ReferenceQuantity {
  return ReferenceQuantity.parse({
    slug: row.slug,
    name: row.name,
    value: row.value,
    definition: row.definition,
    ...provenance(row),
  } satisfies z.input<typeof ReferenceQuantity>);
}

export function toPattern(
  row: typeof t.numericalPatterns.$inferSelect & { siteSlug: string; claimSlug: string | null }
): NumericalPattern {
  return NumericalPattern.parse({
    slug: row.slug,
    siteSlug: row.siteSlug,
    claimSlug: row.claimSlug,
    title: row.title,
    numerator: row.numerator,
    denominator: row.denominator,
    target: row.target,
    ...provenance(row),
  } satisfies z.input<typeof NumericalPattern>);
}

/**
 * Slugs of the records linked through a join table, in the join's authored order:
 * a correlated subquery, so a list reads in one round trip.
 */
function linkedSlugs(link: {
  table: typeof t.claimProponents | typeof t.claimSources | typeof t.timelineEventSources;
  targetTable: typeof t.proponents | typeof t.sources;
  owner: AnyPgColumn;
  ownerId: AnyPgColumn;
  target: AnyPgColumn;
  targetSlug: AnyPgColumn;
  targetId: AnyPgColumn;
  position: AnyPgColumn;
}): SQL<string[]> {
  return sql<string[]>`coalesce((
    select array_agg(${link.targetSlug} order by ${link.position}, ${link.targetSlug})
    from ${link.table} join ${link.targetTable} on ${link.targetId} = ${link.target}
    where ${link.owner} = ${link.ownerId}
  ), '{}')`;
}

export function createNeonSiteData(db: ContentDb): SiteData {
  const parent = alias(t.structures, 'parent');

  const claimProponentSlugs = linkedSlugs({
    table: t.claimProponents,
    owner: t.claimProponents.claimId,
    ownerId: t.claims.id,
    targetTable: t.proponents,
    target: t.claimProponents.proponentId,
    targetSlug: t.proponents.slug,
    targetId: t.proponents.id,
    position: t.claimProponents.position,
  });
  const claimSourceSlugs = linkedSlugs({
    table: t.claimSources,
    owner: t.claimSources.claimId,
    ownerId: t.claims.id,
    targetTable: t.sources,
    target: t.claimSources.sourceId,
    targetSlug: t.sources.slug,
    targetId: t.sources.id,
    position: t.claimSources.position,
  });
  const eventSourceSlugs = linkedSlugs({
    table: t.timelineEventSources,
    owner: t.timelineEventSources.eventId,
    ownerId: t.timelineEvents.id,
    targetTable: t.sources,
    target: t.timelineEventSources.sourceId,
    targetSlug: t.sources.slug,
    targetId: t.sources.id,
    position: t.timelineEventSources.position,
  });

  return {
    async listSites() {
      const rows = await db
        .select()
        .from(t.sites)
        .orderBy(asc(t.sites.position), asc(t.sites.slug));
      return rows.map(toSite);
    },

    async getSite(slug) {
      const [row] = await db.select().from(t.sites).where(eq(t.sites.slug, slug));
      return row ? toSite(row) : null;
    },

    async listStructures(siteSlug) {
      const rows = await db
        .select({ row: t.structures, siteSlug: t.sites.slug, parentSlug: parent.slug })
        .from(t.structures)
        .innerJoin(t.sites, eq(t.structures.siteId, t.sites.id))
        .leftJoin(parent, eq(t.structures.parentId, parent.id))
        .where(eq(t.sites.slug, siteSlug))
        .orderBy(asc(t.structures.position), asc(t.structures.slug));
      return rows.map(({ row, ...slugs }) => toStructure({ ...row, ...slugs }));
    },

    async getMeasurements(structureSlug) {
      const rows = await db
        .select({ row: t.measurements, structureSlug: t.structures.slug })
        .from(t.measurements)
        .innerJoin(t.structures, eq(t.measurements.structureId, t.structures.id))
        .where(eq(t.structures.slug, structureSlug))
        .orderBy(asc(t.measurements.position), asc(t.measurements.slug));
      return rows.map(({ row, ...slugs }) => toMeasurement({ ...row, ...slugs }));
    },

    async listAnchors(siteSlug) {
      const rows = await db
        .select({ row: t.anchors, siteSlug: t.sites.slug, structureSlug: t.structures.slug })
        .from(t.anchors)
        .innerJoin(t.sites, eq(t.anchors.siteId, t.sites.id))
        .leftJoin(t.structures, eq(t.anchors.structureId, t.structures.id))
        .where(eq(t.sites.slug, siteSlug))
        .orderBy(asc(t.anchors.position), asc(t.anchors.slug));
      return rows.map(({ row, ...slugs }) => toAnchor({ ...row, ...slugs }));
    },

    async listClaims(siteSlug) {
      const rows = await db
        .select({
          row: t.claims,
          siteSlug: t.sites.slug,
          structureSlug: t.structures.slug,
          questionSlug: t.questions.slug,
          proponentSlugs: claimProponentSlugs,
          sourceSlugs: claimSourceSlugs,
        })
        .from(t.claims)
        .innerJoin(t.sites, eq(t.claims.siteId, t.sites.id))
        .leftJoin(t.structures, eq(t.claims.structureId, t.structures.id))
        .leftJoin(t.questions, eq(t.claims.questionId, t.questions.id))
        .where(eq(t.sites.slug, siteSlug))
        .orderBy(asc(t.claims.position), asc(t.claims.slug));
      return rows.map(({ row, ...rest }) => toClaim({ ...row, ...rest }));
    },

    async listQuestions(siteSlug) {
      const rows = await db
        .select({ row: t.questions, siteSlug: t.sites.slug })
        .from(t.questions)
        .innerJoin(t.sites, eq(t.questions.siteId, t.sites.id))
        .where(eq(t.sites.slug, siteSlug))
        .orderBy(asc(t.questions.position), asc(t.questions.slug));
      return rows.map(({ row, ...slugs }) => toQuestion({ ...row, ...slugs }));
    },

    async listProponents(slugs) {
      if (slugs.length === 0) return [];
      const rows = await db
        .select()
        .from(t.proponents)
        .where(inArray(t.proponents.slug, slugs))
        .orderBy(asc(t.proponents.position), asc(t.proponents.slug));
      return rows.map(toProponent);
    },

    async listSources(slugs) {
      if (slugs.length === 0) return [];
      const rows = await db
        .select()
        .from(t.sources)
        .where(inArray(t.sources.slug, slugs))
        .orderBy(asc(t.sources.position), asc(t.sources.slug));
      return rows.map(toSource);
    },

    async listTimeline(siteSlug) {
      const rows = await db
        .select({
          row: t.timelineEvents,
          siteSlug: t.sites.slug,
          structureSlug: t.structures.slug,
          sourceSlugs: eventSourceSlugs,
        })
        .from(t.timelineEvents)
        .innerJoin(t.sites, eq(t.timelineEvents.siteId, t.sites.id))
        .leftJoin(t.structures, eq(t.timelineEvents.structureId, t.structures.id))
        .where(eq(t.sites.slug, siteSlug))
        // Chronological; ties keep the authored order (as the mock's stable sort does).
        .orderBy(
          asc(t.timelineEvents.startYear),
          asc(t.timelineEvents.endYear),
          asc(t.timelineEvents.position),
          asc(t.timelineEvents.slug)
        );
      return rows.map(({ row, ...rest }) => toTimelineEvent({ ...row, ...rest }));
    },

    async listAlignments(siteSlug) {
      const rows = await db
        .select({
          row: t.alignmentHypotheses,
          siteSlug: t.sites.slug,
          structureSlug: t.structures.slug,
          claimSlug: t.claims.slug,
        })
        .from(t.alignmentHypotheses)
        .innerJoin(t.sites, eq(t.alignmentHypotheses.siteId, t.sites.id))
        .innerJoin(t.structures, eq(t.alignmentHypotheses.structureId, t.structures.id))
        .leftJoin(t.claims, eq(t.alignmentHypotheses.claimId, t.claims.id))
        .where(eq(t.sites.slug, siteSlug))
        .orderBy(asc(t.alignmentHypotheses.position), asc(t.alignmentHypotheses.slug));
      return rows.map(({ row, ...slugs }) => toAlignment({ ...row, ...slugs }));
    },

    async listReferenceQuantities() {
      const rows = await db
        .select()
        .from(t.referenceQuantities)
        .orderBy(asc(t.referenceQuantities.position), asc(t.referenceQuantities.slug));
      return rows.map(toReferenceQuantity);
    },

    async listPatterns(siteSlug) {
      const rows = await db
        .select({ row: t.numericalPatterns, siteSlug: t.sites.slug, claimSlug: t.claims.slug })
        .from(t.numericalPatterns)
        .innerJoin(t.sites, eq(t.numericalPatterns.siteId, t.sites.id))
        .leftJoin(t.claims, eq(t.numericalPatterns.claimId, t.claims.id))
        .where(eq(t.sites.slug, siteSlug))
        .orderBy(asc(t.numericalPatterns.position), asc(t.numericalPatterns.slug));
      return rows.map(({ row, ...slugs }) => toPattern({ ...row, ...slugs }));
    },
  };
}
