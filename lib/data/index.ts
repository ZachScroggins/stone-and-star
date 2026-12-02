import 'server-only';

import { mockSiteData } from './mock';
import { neonSiteData } from './neon';
import type { SiteData } from './types';

/**
 * The app's data source: the mock files by default, or the Neon content tables when
 * `SITE_DATA_SOURCE=neon` (they must be migrated and seeded on that database first).
 */
export function getSiteData(): SiteData {
  const source = process.env.SITE_DATA_SOURCE || 'mock';
  if (source === 'neon') return neonSiteData;
  if (source === 'mock') return mockSiteData;
  throw new Error(`SITE_DATA_SOURCE must be "mock" or "neon", got "${source}"`);
}

export type { SiteData };
