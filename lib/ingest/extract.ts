import { generateText, type LanguageModel, Output } from 'ai';

import {
  CANDIDATE_KINDS,
  type CandidatePayload,
  type ExtractedItem,
  ExtractionOutput,
  type Finding,
  type RunStats,
  type Verification,
} from '@/lib/contracts/ingestion';
import { MEASUREMENT_PROPERTIES } from '@/lib/contracts/site';
import {
  BASIS,
  type CandidateKind,
  DATE_PRECISIONS,
  MEASUREMENT_CONDITIONS,
  RECEPTION,
} from '@/lib/vocab';

import { compareCandidate, type ExistingRecords } from './compare';
import { type NormalizeContext, normalizeItem } from './normalize';
import { normalizeWithMap, verifyQuote } from './verify';

// Extraction: run the model over one source snapshot with structured output, then
// check what came back. No keys and no database here: the caller passes a model
// (scripts/ingest.ts builds it for the local or API path) and the existing records,
// and decides what to write. Every item becomes a candidate, valid or not, so a
// reviewer sees fabrications and near misses instead of having them silently dropped.

/** What the model is told about the site. Slugs come from the database, never from the model. */
export interface ExtractionContext {
  siteSlug: string;
  sourceSlug: string;
  structures: { slug: string; name: string }[];
  claims: { slug: string; statement: string }[];
}

/**
 * The user prompt: the allowed slugs and values, then the source text. The text is
 * wrapped in <source> tags; a closing tag inside it is broken up so the text can't
 * end the block early (a quote from that spot then fails verification, which is safe).
 */
export function buildExtractionPrompt(ctx: ExtractionContext, text: string): string {
  const list = (items: string[]) => items.map((i) => `- ${i}`).join('\n');
  const properties = Object.entries(MEASUREMENT_PROPERTIES).map(
    ([key, p]) => `${key}: ${p.label} (canonical unit ${p.unit})`
  );
  return `Site: ${ctx.siteSlug}

Structures (use these slugs):
${list(ctx.structures.map((s) => `${s.slug}: ${s.name}`))}

Measurement properties:
${list(properties)}

Measurement conditions: ${MEASUREMENT_CONDITIONS.join(', ')}
Date precisions: ${DATE_PRECISIONS.join(', ')}
Claim basis values: ${BASIS.join(', ')}
Reception values: ${RECEPTION.join(', ')}

Claims already recorded (for labels only):
${ctx.claims.length > 0 ? list(ctx.claims.map((c) => `${c.slug}: ${c.statement}`)) : '- (none)'}

<source slug="${ctx.sourceSlug}">
${text.replaceAll('</source', '<\\/source')}
</source>`;
}

export interface ExtractionCallOptions {
  system?: string;
  maxOutputTokens?: number;
  providerOptions?: Parameters<typeof generateText>[0]['providerOptions'];
}

export interface ExtractionResult {
  output: ExtractionOutput;
  /** The model the provider reports, when it reports one. */
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
}

/** One structured-output call over the snapshot. */
export async function runExtractionModel(opts: {
  model: LanguageModel;
  callOptions: ExtractionCallOptions;
  context: ExtractionContext;
  text: string;
}): Promise<ExtractionResult> {
  const result = await generateText({
    model: opts.model,
    ...opts.callOptions,
    output: Output.object({ schema: ExtractionOutput, name: 'extraction' }),
    prompt: buildExtractionPrompt(opts.context, opts.text),
  });
  // The Claude Code provider reports its alias ("sonnet") as the model; the model it
  // resolved to is in its usage metadata.
  const resolved = Object.keys(
    (result.providerMetadata?.['claude-code']?.modelUsage as object | undefined) ?? {}
  );
  return {
    output: result.output,
    modelId: resolved.length === 1 ? `claude-code:${resolved[0]}` : result.response.modelId,
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
  };
}

/** The model's output as one list, in kind order. */
export function flattenOutput(output: ExtractionOutput): ExtractedItem[] {
  return [
    ...output.measurements.map((item) => ({ kind: 'measurement' as const, item })),
    ...output.events.map((item) => ({ kind: 'event' as const, item })),
    ...output.claims.map((item) => ({ kind: 'claim' as const, item })),
    ...output.labels.map((item) => ({ kind: 'label' as const, item })),
  ];
}

export interface ProcessedCandidate {
  kind: CandidateKind;
  extracted: ExtractedItem['item'];
  payload: CandidatePayload | null;
  quote: string;
  locator: ExtractedItem['item']['locator'];
  verification: Verification;
  findings: Finding[];
  validationErrors: string[];
}

/** Normalize, verify and compare every item. Pure: same input, same result. */
export function processExtraction(
  output: ExtractionOutput,
  opts: { text: string; context: NormalizeContext; existing: ExistingRecords }
): ProcessedCandidate[] {
  const snapshot = normalizeWithMap(opts.text);
  return flattenOutput(output).map((extracted) => {
    const { candidate, errors } = normalizeItem(extracted, opts.context);
    return {
      kind: extracted.kind,
      extracted: extracted.item,
      payload: candidate?.payload ?? null,
      quote: extracted.item.quote,
      locator: extracted.item.locator,
      verification: verifyQuote(extracted.item.quote, snapshot),
      findings: candidate ? compareCandidate(candidate, opts.existing) : [],
      validationErrors: errors,
    };
  });
}

/** Run stats from the processed candidates. */
export function summarize(
  candidates: ProcessedCandidate[],
  extra: Pick<RunStats, 'durationMs' | 'inputTokens' | 'outputTokens'>
): RunStats {
  const byKind = Object.fromEntries(CANDIDATE_KINDS.map((k) => [k, 0])) as RunStats['byKind'];
  for (const c of candidates) byKind[c.kind] += 1;
  const verified = candidates.filter((c) => c.verification.verified).length;
  const findings = candidates.flatMap((c) => c.findings);
  return {
    candidates: candidates.length,
    byKind,
    verified,
    unverified: candidates.length - verified,
    invalid: candidates.filter((c) => c.validationErrors.length > 0).length,
    duplicates: findings.filter((f) => f.type === 'duplicate').length,
    conflicts: findings.filter((f) => f.type === 'conflict').length,
    durationMs: Math.round(extra.durationMs),
    ...(extra.inputTokens !== undefined && { inputTokens: extra.inputTokens }),
    ...(extra.outputTokens !== undefined && { outputTokens: extra.outputTokens }),
  };
}
