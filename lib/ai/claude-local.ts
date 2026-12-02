import 'server-only';

import type { ToolSet } from 'ai';
import { claudeCode, createAiSdkMcpServer } from 'ai-sdk-provider-claude-code';

import { TOOL_NAMES } from '@/lib/contracts/tools';
import type { ModelRole } from '@/lib/vocab';

import { CLAUDE_LOCAL_LOCKDOWN, neutralCwd } from './claude-local-lockdown';
import { mcpToolName, TOOL_SERVER_NAME } from './tools';

// OWNER-ONLY, DEVELOPMENT-ONLY. Runs Claude Code on the owner's own subscription so
// the site can be tried locally without API cost. Anthropic's terms do not allow
// serving other people through consumer-plan credentials, so this module must never
// reach production: it is imported only behind a NODE_ENV === 'development' check
// (see models.ts) and `ai-sdk-provider-claude-code` is a devDependency.

if (process.env.NODE_ENV !== 'development') {
  throw new Error('claude-local is development-only');
}

// A neutral, empty working directory: the repo's CLAUDE.md / AGENTS.md (builder
// instructions) must never reach the guide.
const NEUTRAL_CWD = neutralCwd('stone-and-star-guide');

/** Tool turns plus the final answer; matches the API path's step limit. */
export const LOCAL_MAX_TURNS = 6;

export function localClaudeModel(role: ModelRole, systemPrompt: string, tools?: ToolSet) {
  const appTools = tools && Object.keys(tools).length > 0;
  return claudeCode(role === 'chat' ? 'sonnet' : 'haiku', {
    // No settings, built-in tools, sessions or API credentials (see the lockdown).
    // The only tools are the app's own, served in-process and allow-listed by name.
    ...CLAUDE_LOCAL_LOCKDOWN,
    systemPrompt,
    cwd: NEUTRAL_CWD,
    ...(appTools
      ? {
          mcpServers: {
            [TOOL_SERVER_NAME]: createAiSdkMcpServer(
              TOOL_SERVER_NAME,
              tools as Parameters<typeof createAiSdkMcpServer>[1]
            ),
          },
          allowedTools: TOOL_NAMES.filter((n) => n in tools).map(mcpToolName),
        }
      : { allowedTools: [] }),
    maxTurns: appTools ? LOCAL_MAX_TURNS : 1,
  });
}
