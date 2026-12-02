// Ingestion: extract candidate facts from one source snapshot into the review queue.
//
//   npx tsx --env-file=.env.development.local scripts/ingest.ts <snapshot.txt> --source <slug>
//     [--site giza] [--provider local|api] [--dry-run] [--retrieved-at <ISO date>] [--url <url>]
//     [--note <text>]
//
// Reads the snapshot (plain UTF-8 text: the retrieved document, or for podcasts and
// videos only the hand-captured snippet), runs the extraction model with structured
// output, verifies every quote against the snapshot, compares each candidate with the
// approved records already in Neon, and writes the snapshot, the run and its
// candidates (status `pending`) in one transaction. Nothing reaches the public tables.
// --dry-run prints the candidates and writes nothing (without NEON_DATABASE_URL it
// compares against the mock data instead).
//
// Providers:
//   --provider local (default)  The owner's Claude Code login, locked down like the
//                               guide's local path. Owner and development only.
//   --provider api              @ai-sdk/anthropic with the pinned EXTRACTION_MODEL_ID and
//                               ANTHROPIC_API_KEY from the environment. This is the
//                               path evals use.
//
// Use the dev branch (.env.development.local). Writing to production is the owner's call.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { createAnthropic } from '@ai-sdk/anthropic';
import { neon, Pool } from '@neondatabase/serverless';
import type { LanguageModel } from 'ai';
import { and, eq } from 'drizzle-orm';
import { drizzle as drizzleHttp } from 'drizzle-orm/neon-http';
import { drizzle as drizzlePool } from 'drizzle-orm/neon-serverless';

import { CLAUDE_LOCAL_LOCKDOWN, neutralCwd } from '../lib/ai/claude-local-lockdown';
import { EXTRACTION_MODEL_ID } from '../lib/ai/model-ids';
import { EXTRACTION_PROMPT_VERSION, EXTRACTION_SYSTEM_PROMPT } from '../lib/ai/prompts';
import {
  INGEST_PROVIDERS,
  INGESTION_SCHEMA_VERSION,
  type RunConfig,
} from '../lib/contracts/ingestion';
import { Slug } from '../lib/contracts/site';
import { mockSiteData } from '../lib/data/mock';
import { createNeonSiteData } from '../lib/data/neon-core';
import type { SiteData } from '../lib/data/types';
import * as schema from '../lib/db/schema';
import { assertWritableDatabase } from '../lib/db/target';
import type { ExistingRecords } from '../lib/ingest/compare';
import {
  type ExtractionCallOptions,
  type ProcessedCandidate,
  processExtraction,
  runExtractionModel,
  summarize,
} from '../lib/ingest/extract';
import { MIN_QUOTE_LENGTH, NORMALIZATION_VERSION } from '../lib/ingest/verify';
import type { IngestProvider } from '../lib/vocab';

const MAX_OUTPUT_TOKENS = 8000;
/** Structured output answers through a tool call; leave room for one schema retry. */
const LOCAL_MAX_TURNS = 3;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    source: { type: 'string' },
    site: { type: 'string', default: 'giza' },
    provider: { type: 'string', default: 'local' },
    'dry-run': { type: 'boolean', default: false },
    'retrieved-at': { type: 'string' },
    url: { type: 'string' },
    note: { type: 'string' },
    production: { type: 'boolean', default: false },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function buildModel(
  provider: IngestProvider
): Promise<{ model: LanguageModel; label: string; callOptions: ExtractionCallOptions }> {
  if (provider === 'local') {
    // Owner-only, development-only: never in CI, on Vercel or in production.
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL || process.env.CI) {
      fail('--provider local is for the owner on a development machine only.');
    }
    const { claudeCode } = await import('ai-sdk-provider-claude-code');
    return {
      model: claudeCode('sonnet', {
        ...CLAUDE_LOCAL_LOCKDOWN,
        // The provider folds a `system` call option into the prompt; set it here.
        systemPrompt: EXTRACTION_SYSTEM_PROMPT,
        cwd: neutralCwd('stone-and-star-ingest'),
        allowedTools: [],
        maxTurns: LOCAL_MAX_TURNS,
      }),
      label: 'claude-code:sonnet',
      callOptions: {},
    };
  }
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) fail('--provider api needs ANTHROPIC_API_KEY in the environment.');
  return {
    model: createAnthropic({ apiKey })(EXTRACTION_MODEL_ID),
    label: EXTRACTION_MODEL_ID,
    callOptions: { system: EXTRACTION_SYSTEM_PROMPT, maxOutputTokens: MAX_OUTPUT_TOKENS },
  };
}

async function loadExisting(data: SiteData, siteSlug: string) {
  const structures = await data.listStructures(siteSlug);
  if (structures.length === 0) fail(`No structures for site "${siteSlug}". Is it seeded?`);
  const measurements = (
    await Promise.all(structures.map((s) => data.getMeasurements(s.slug)))
  ).flat();
  const [events, claims] = await Promise.all([
    data.listTimeline(siteSlug),
    data.listClaims(siteSlug),
  ]);
  const existing: ExistingRecords = { measurements, events, claims };
  return { structures, claims, existing };
}

function describe(c: ProcessedCandidate, i: number): string {
  const v = c.verification;
  const lines = [
    `#${i + 1} ${c.kind}  ${v.verified ? `quote verified [${v.charStart}, ${v.charEnd})${v.occurrences > 1 ? ` x${v.occurrences}` : ''}` : `quote NOT verified (${v.reason})`}`,
    `   quote:   "${c.quote}"`,
    `   locator: ${c.locator.kind} ${c.locator.value}`,
    `   payload: ${c.payload ? JSON.stringify(c.payload) : '(invalid)'}`,
  ];
  for (const e of c.validationErrors) lines.push(`   error:   ${e}`);
  for (const f of c.findings)
    lines.push(`   ${f.type}: ${f.recordKind} ${f.recordSlug}: ${f.reason}`);
  return lines.join('\n');
}

async function main() {
  const [file] = positionals;
  if (!file || !values.source) {
    fail(
      'Usage: scripts/ingest.ts <snapshot.txt> --source <slug> [--site giza] [--provider local|api] [--dry-run]'
    );
  }
  const sourceSlug = Slug.safeParse(values.source);
  const siteSlug = Slug.safeParse(values.site);
  if (!sourceSlug.success || !siteSlug.success)
    fail('--source and --site must be kebab-case slugs.');
  const provider = values.provider as IngestProvider;
  if (!INGEST_PROVIDERS.includes(provider))
    fail(`--provider must be one of: ${INGEST_PROVIDERS.join(', ')}`);
  const retrievedAt = values['retrieved-at'] ? new Date(values['retrieved-at']) : new Date();
  if (Number.isNaN(retrievedAt.getTime())) fail('--retrieved-at must be a date (ISO 8601).');
  const dryRun = values['dry-run'];

  const text = await readFile(file, 'utf8');
  if (text.trim().length === 0) fail(`${file} is empty.`);
  const contentHash = createHash('sha256').update(text, 'utf8').digest('hex');

  const url = process.env.NEON_DATABASE_URL;
  if (!url && !dryRun)
    fail('NEON_DATABASE_URL is not set. Pass --env-file=.env.development.local.');
  if (url && !dryRun) assertWritableDatabase();
  const data = url ? createNeonSiteData(drizzleHttp({ client: neon(url), schema })) : mockSiteData;
  if (!url) console.log('NEON_DATABASE_URL is not set: comparing against the mock data.');
  const { structures, claims, existing } = await loadExisting(data, siteSlug.data);

  const { model, label, callOptions } = await buildModel(provider);
  console.log(
    `Extracting from ${file} (${text.length} chars, sha256 ${contentHash.slice(0, 12)}…) with ${label}…`
  );
  const startedAt = new Date();
  const result = await runExtractionModel({
    model,
    callOptions,
    text,
    context: {
      siteSlug: siteSlug.data,
      sourceSlug: sourceSlug.data,
      structures: structures.map((s) => ({ slug: s.slug, name: s.name })),
      claims: claims.map((c) => ({ slug: c.slug, statement: c.statement })),
    },
  });
  const finishedAt = new Date();

  const candidates = processExtraction(result.output, {
    text,
    context: {
      siteSlug: siteSlug.data,
      structureSlugs: new Set(structures.map((s) => s.slug)),
      claimSlugs: new Set(claims.map((c) => c.slug)),
    },
    existing,
  });
  const stats = summarize(candidates, {
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
  });

  console.log(
    candidates.length === 0 ? '\nNo candidates.' : `\n${candidates.map(describe).join('\n\n')}`
  );
  console.log(`\n${JSON.stringify(stats)}`);
  if (dryRun) {
    console.log('\nDry run: nothing written.');
    return;
  }

  const config: RunConfig = {
    provider,
    siteSlug: siteSlug.data,
    ...(provider === 'api' && { maxOutputTokens: MAX_OUTPUT_TOKENS }),
    normalizationVersion: NORMALIZATION_VERSION,
    minQuoteLength: MIN_QUOTE_LENGTH,
  };
  const pool = new Pool({ connectionString: process.env.NEON_DATABASE_URL_UNPOOLED ?? url });
  const db = drizzlePool({ client: pool, schema });
  try {
    const runId = await db.transaction(async (tx) => {
      const [source] = await tx
        .select({ id: schema.sources.id })
        .from(schema.sources)
        .where(eq(schema.sources.slug, sourceSlug.data));
      if (!source) {
        console.warn(
          `\nSource "${sourceSlug.data}" is not in \`sources\`: its candidates can't be promoted until it is.`
        );
      }
      await tx
        .insert(schema.sourceSnapshots)
        .values({
          sourceSlug: sourceSlug.data,
          sourceId: source?.id ?? null,
          text,
          contentHash,
          retrievedAt,
          url: values.url ?? null,
          note: values.note ?? null,
        })
        .onConflictDoNothing();
      const [snapshot] = await tx
        .select({ id: schema.sourceSnapshots.id })
        .from(schema.sourceSnapshots)
        .where(
          and(
            eq(schema.sourceSnapshots.sourceSlug, sourceSlug.data),
            eq(schema.sourceSnapshots.contentHash, contentHash)
          )
        );
      const [run] = await tx
        .insert(schema.ingestionRuns)
        .values({
          snapshotId: snapshot.id,
          sourceSlug: sourceSlug.data,
          siteSlug: siteSlug.data,
          provider,
          model: result.modelId ?? label,
          promptVersion: EXTRACTION_PROMPT_VERSION,
          payloadSchemaVersion: INGESTION_SCHEMA_VERSION,
          config,
          stats,
          startedAt,
          finishedAt,
        })
        .returning({ id: schema.ingestionRuns.id });
      if (candidates.length > 0) {
        await tx.insert(schema.extractionCandidates).values(
          candidates.map((c, position) => ({
            runId: run.id,
            position,
            kind: c.kind,
            extracted: c.extracted,
            payload: c.payload,
            quote: c.quote,
            locator: c.locator,
            passageVerified: c.verification.verified,
            charStart: c.verification.verified ? c.verification.charStart : null,
            charEnd: c.verification.verified ? c.verification.charEnd : null,
            quoteOccurrences: c.verification.verified ? c.verification.occurrences : 0,
            normalizationVersion: c.verification.normalizationVersion,
            findings: c.findings,
            validationErrors: c.validationErrors,
          }))
        );
      }
      return run.id;
    });
    console.log(`\nWrote run ${runId} with ${candidates.length} pending candidates.`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
