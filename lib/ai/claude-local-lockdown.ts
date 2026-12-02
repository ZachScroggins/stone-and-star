import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ClaudeCodeSettings } from 'ai-sdk-provider-claude-code';

// The lockdown every use of the local Claude Code provider shares: the guide
// (lib/ai/claude-local.ts) and the ingestion script (scripts/ingest.ts). OWNER-ONLY,
// DEVELOPMENT-ONLY. No `server-only` so the tsx script can import it; it only holds
// settings (the type import is erased), so it pulls nothing into a bundle.

/**
 * Settings that strip Claude Code down to a plain model: no user, project or local
 * settings, hooks, skills or MCP servers; no built-in tools (Bash, Read, Write, Edit,
 * WebFetch, ...); no permission prompts or saved sessions; prompts sent verbatim
 * (no @file expansion or slash commands); and no API credentials, so it always runs
 * on the owner's subscription login (the provider forwards ANTHROPIC_* variables).
 */
export const CLAUDE_LOCAL_LOCKDOWN = {
  settingSources: [],
  tools: [],
  permissionMode: 'dontAsk',
  permissionPrompts: 'none',
  persistSession: false,
  verbatimPrompts: true,
  env: { ANTHROPIC_API_KEY: undefined, ANTHROPIC_AUTH_TOKEN: undefined },
} satisfies ClaudeCodeSettings;

/**
 * A neutral, empty working directory, so the repo's CLAUDE.md / AGENTS.md (builder
 * instructions) never reach the model.
 */
export function neutralCwd(name: string): string {
  const dir = join(tmpdir(), name);
  mkdirSync(dir, { recursive: true });
  return dir;
}
