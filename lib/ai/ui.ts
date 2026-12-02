import type { InferUITools, UIMessage } from 'ai';
import type { z } from 'zod';

import {
  CalculateRatioOutput,
  GetMeasurementOutput,
  SearchEvidenceOutput,
  TOOL_NAMES,
  type ToolName,
  UpdateSceneOutput,
} from '@/lib/contracts/tools';
import type { KeySource } from '@/lib/vocab';

import type { GuideTools } from './tools';

// The guide's UI message shape, shared by the chat route and the chat bar.

export type GuardStatus = 'checking' | 'passed' | 'declined' | 'skipped';

export type GuideDataParts = {
  /** The guard step's progress, shown first in the activity trace. */
  guard: { status: GuardStatus };
};

export type GuideMetadata = { keySource?: KeySource };

export type GuideUIMessage = UIMessage<GuideMetadata, GuideDataParts, InferUITools<GuideTools>>;

const OUTPUTS = {
  searchEvidence: SearchEvidenceOutput,
  getMeasurement: GetMeasurementOutput,
  calculateRatio: CalculateRatioOutput,
  updateScene: UpdateSceneOutput,
} satisfies Record<ToolName, z.ZodType>;

export type ToolOutputs = { [K in ToolName]: z.infer<(typeof OUTPUTS)[K]> };

export type GuideToolCall = {
  [K in ToolName]: {
    id: string;
    name: K;
    input: unknown;
    status: 'running' | 'done' | 'error';
    output: ToolOutputs[K] | null;
  };
}[ToolName];

/**
 * The API path streams static `tool-<name>` parts; the local Claude Code path
 * streams `dynamic-tool` parts named `mcp__stone-and-star__<name>` whose output is
 * an MCP result with the JSON in a text block. Unwrap that text block.
 */
function unwrapMcp(output: unknown): unknown {
  if (typeof output === 'string') {
    try {
      return JSON.parse(output);
    } catch {
      return output;
    }
  }
  if (Array.isArray(output)) {
    const text = output.find((c) => c?.type === 'text')?.text;
    return typeof text === 'string' ? unwrapMcp(text) : output;
  }
  if (output && typeof output === 'object' && 'content' in output) {
    return unwrapMcp((output as { content: unknown }).content);
  }
  return output;
}

function toolName(raw: string): ToolName | null {
  const name = raw.replace(/^mcp__stone-and-star__/, '');
  return (TOOL_NAMES as readonly string[]).includes(name) ? (name as ToolName) : null;
}

/** The app's tool calls in a message, in order, with outputs checked against their contracts. */
export function guideToolCalls(message: GuideUIMessage): GuideToolCall[] {
  const calls: GuideToolCall[] = [];
  for (const part of message.parts) {
    let raw: string;
    if (part.type === 'dynamic-tool') raw = part.toolName;
    else if (part.type.startsWith('tool-')) raw = part.type.slice(5);
    else continue;
    const name = toolName(raw);
    if (!name) continue;
    const p = part as { toolCallId: string; state: string; input?: unknown; output?: unknown };
    const status =
      p.state === 'output-available' ? 'done' : p.state.startsWith('output-') ? 'error' : 'running';
    let output = null;
    if (status === 'done') {
      const parsed = OUTPUTS[name].safeParse(
        part.type === 'dynamic-tool' ? unwrapMcp(p.output) : p.output
      );
      output = parsed.success ? parsed.data : null;
    }
    calls.push({
      id: p.toolCallId,
      name,
      input: p.input,
      status: status === 'done' && output === null ? 'error' : status,
      output,
    } as GuideToolCall);
  }
  return calls;
}
