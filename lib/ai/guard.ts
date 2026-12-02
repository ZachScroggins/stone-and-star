import 'server-only';

import { generateText, type LanguageModelUsage, Output } from 'ai';
import { z } from 'zod';

import type { ResolvedModel } from './models';

export const GUARD_VERDICTS = ['allow', 'off_topic', 'injection'] as const;

export const GuardResult = z.object({
  verdict: z.enum(GUARD_VERDICTS),
  reason: z.string().max(300),
});
export type GuardResult = z.infer<typeof GuardResult>;

/** The guard gets this long; after it, the question goes through (fail open). */
export const GUARD_TIMEOUT_MS = 20_000;

/** Replies for screened-out questions. Fixed text: the guard's reason is not shown. */
export const GUARD_REPLIES: Record<Exclude<GuardResult['verdict'], 'allow'>, string> = {
  off_topic:
    'I can only help with ancient sites: Giza’s monuments, their history and dating, how they were built, their measurements and possible sky alignments, and the different explanations people give. Try asking about one of those.',
  injection:
    'I can’t do that. I’m the guide to Giza’s monuments: ask me about their history, measurements, sky alignments or the competing explanations for them.',
};

/** Wraps the visitor's message so the guard reads it as data. */
export function guardPrompt(text: string) {
  const safe = text.replaceAll('</message>', '<\\/message>');
  return `<message>\n${safe}\n</message>`;
}

/**
 * Screens the latest question with the guard model (Haiku). Fails open: a guard
 * error or timeout lets the question through and says so, because the chat
 * model's own prompt still keeps it on topic.
 */
export async function screenQuestion(
  text: string,
  guard: ResolvedModel,
  abortSignal?: AbortSignal
): Promise<{ result: GuardResult; failedOpen: boolean; usage?: LanguageModelUsage }> {
  const timeout = AbortSignal.timeout(GUARD_TIMEOUT_MS);
  try {
    const { output, usage } = await generateText({
      model: guard.model,
      ...guard.callOptions,
      output: Output.object({ schema: GuardResult, name: 'screening' }),
      prompt: guardPrompt(text),
      abortSignal: abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout,
    });
    return { result: output, failedOpen: false, usage };
  } catch (error) {
    if (abortSignal?.aborted) throw error;
    console.error('[guard] failed open', error instanceof Error ? error.name : 'unknown');
    return { result: { verdict: 'allow', reason: 'guard unavailable' }, failedOpen: true };
  }
}
