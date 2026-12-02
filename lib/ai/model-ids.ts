import type { ModelRole } from '@/lib/vocab';

// Pinned model IDs (Anthropic docs, 2026-11). Change them here only. No `server-only`:
// IDs aren't secrets, and the ingestion script (run with tsx) needs them too.

export const MODEL_IDS: Record<ModelRole, string> = {
  chat: 'claude-sonnet-5-5',
  guard: 'claude-haiku-5-5',
};

/** Ingestion extraction (API path). The local path uses the Claude Code `sonnet` alias. */
export const EXTRACTION_MODEL_ID = MODEL_IDS.chat;
