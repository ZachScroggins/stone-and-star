import 'server-only';

import { cacheLife, cacheTag } from 'next/cache';

import { getDb } from '@/lib/db';

import { createNeonSiteData } from './neon-core';
import type { SiteData } from './types';

// SiteData from the Neon content tables, cached with Cache Components so pages that
// read it (/giza) stay prerendered: each read fills a 'use cache' entry at build time
// and becomes part of the static shell. Content changes only when reviewed data is
// promoted, so entries live for the `max` profile; promotion calls
// revalidateTag(CONTENT_TAG) (or the per-site tag) to refresh them.

/** Every content read carries this tag. */
export const CONTENT_TAG = 'content';
/** Reads scoped to one site also carry `content:site:<slug>`. */
export const siteContentTag = (siteSlug: string) => `content:site:${siteSlug}`;

const neon = () => createNeonSiteData(getDb());

async function listSites() {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG);
  return neon().listSites();
}

async function getSite(slug: string) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG, siteContentTag(slug));
  return neon().getSite(slug);
}

async function listStructures(siteSlug: string) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG, siteContentTag(siteSlug));
  return neon().listStructures(siteSlug);
}

async function getMeasurements(structureSlug: string) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG);
  return neon().getMeasurements(structureSlug);
}

async function listAnchors(siteSlug: string) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG, siteContentTag(siteSlug));
  return neon().listAnchors(siteSlug);
}

async function listClaims(siteSlug: string) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG, siteContentTag(siteSlug));
  return neon().listClaims(siteSlug);
}

async function listQuestions(siteSlug: string) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG, siteContentTag(siteSlug));
  return neon().listQuestions(siteSlug);
}

async function listProponents(slugs: string[]) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG);
  return neon().listProponents(slugs);
}

async function listSources(slugs: string[]) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG);
  return neon().listSources(slugs);
}

async function listTimeline(siteSlug: string) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG, siteContentTag(siteSlug));
  return neon().listTimeline(siteSlug);
}

async function listAlignments(siteSlug: string) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG, siteContentTag(siteSlug));
  return neon().listAlignments(siteSlug);
}

async function listReferenceQuantities() {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG);
  return neon().listReferenceQuantities();
}

async function listPatterns(siteSlug: string) {
  'use cache';
  cacheLife('max');
  cacheTag(CONTENT_TAG, siteContentTag(siteSlug));
  return neon().listPatterns(siteSlug);
}

export const neonSiteData: SiteData = {
  listSites,
  getSite,
  listStructures,
  getMeasurements,
  listAnchors,
  listClaims,
  listQuestions,
  listProponents,
  listSources,
  listTimeline,
  listAlignments,
  listReferenceQuantities,
  listPatterns,
};
