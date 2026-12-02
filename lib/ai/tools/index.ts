import 'server-only';

import { tool } from 'ai';

import {
  CalculateRatioInput,
  GetMeasurementInput,
  SearchEvidenceInput,
  type ToolName,
  UpdateSceneInput,
} from '@/lib/contracts/tools';

import {
  calculateRatio,
  getMeasurement,
  searchEvidence,
  type ToolContext,
  updateScene,
} from './handlers';

/** Name of the in-process MCP server on the local Claude Code path. */
export const TOOL_SERVER_NAME = 'stone-and-star';

/** How Claude Code names an MCP tool: allow-list exactly these, nothing else. */
export const mcpToolName = (name: ToolName) => `mcp__${TOOL_SERVER_NAME}__${name}`;

export interface ToolCallLog {
  tool: ToolName;
  input: unknown;
  outputSummary: string;
  status: 'ok' | 'error';
  latencyMs: number;
}

export interface ToolRunContext extends ToolContext {
  /** Called once per tool call, after it finishes. Must not throw. */
  onToolCall?: (entry: ToolCallLog) => void;
}

const DESCRIPTIONS: Record<ToolName, string> = {
  searchEvidence:
    'Search the site’s records: contested questions and both sides’ claims (with reception and basis labels, who argues them, evidence cited, limits), timeline datings, proposed sky alignments, numerical patterns, measurements and proponents. Returns records and their sources. Use it before answering any question about the site’s history, dating, construction, alignments or competing explanations.',
  getMeasurement:
    'Get a structure’s measurements (metres, degrees) by condition: as built, surviving, reconstructed. Derived lengths (perimeter, half-base, base-diagonal, slant-height) are computed from the stored ones. Use it instead of quoting figures from memory.',
  calculateRatio:
    'Divide one quantity by another: a reference constant (earth-polar-radius, earth-equatorial-radius, earth-meridional-circumference, earth-equatorial-circumference) or a structure length in a condition. With a target, also returns how far the ratio is from it and two chances: that one ratio named in advance lands this close, and that a search of every ratio the data offers finds one this close. Use it for any numerical-pattern claim.',
  updateScene:
    'Change the 3D scene the visitor is looking at: focus the camera on a structure or anchor (e.g. great-pyramid-center), highlight structures, set the epoch (astronomical year, 1 BCE = 0, e.g. -2560 for 2561 BCE), switch layers (dimensions, alignment, skyDome, labels, constellations), switch to sky view, set the day and solar hour, select a celestial target (star:HIP-<n>, sun:…), show the as-built or surviving models, open an info panel tab, or open the coincidence explorer. Use it when showing something helps the answer; the visitor sees the change at once.',
};

const SUMMARIES: { [K in ToolName]: (output: Awaited<ReturnType<HandlerMap[K]>>) => string } = {
  searchEvidence: (o) => `${o.results.length} records, ${o.sources.length} sources`,
  getMeasurement: (o) => `${o.structure?.slug ?? 'no structure'}: ${o.measurements.length} values`,
  calculateRatio: (o) => (o.ok ? `ratio ${o.value}` : 'missing term'),
  updateScene: (o) => `${o.applied.length} applied, ${o.rejected.length} rejected`,
};

const HANDLERS = { searchEvidence, getMeasurement, calculateRatio, updateScene };
type HandlerMap = typeof HANDLERS;

function logged<K extends ToolName>(name: K, ctx: ToolRunContext) {
  const handler = HANDLERS[name] as (
    input: Parameters<HandlerMap[K]>[0],
    ctx: ToolContext
  ) => ReturnType<HandlerMap[K]>;
  return async (input: Parameters<HandlerMap[K]>[0]) => {
    const started = performance.now();
    try {
      const output = await handler(input, ctx);
      ctx.onToolCall?.({
        tool: name,
        input,
        outputSummary: SUMMARIES[name](output as Awaited<ReturnType<HandlerMap[K]>>),
        status: 'ok',
        latencyMs: Math.round(performance.now() - started),
      });
      return output;
    } catch (error) {
      ctx.onToolCall?.({
        tool: name,
        input,
        outputSummary: error instanceof Error ? error.name : 'error',
        status: 'error',
        latencyMs: Math.round(performance.now() - started),
      });
      throw error;
    }
  };
}

/**
 * The guide's tools for one request. The API path passes these to `streamText`;
 * the local Claude Code path bridges the same objects into an in-process MCP server.
 */
export function buildTools(ctx: ToolRunContext) {
  return {
    searchEvidence: tool({
      description: DESCRIPTIONS.searchEvidence,
      inputSchema: SearchEvidenceInput,
      execute: logged('searchEvidence', ctx),
    }),
    getMeasurement: tool({
      description: DESCRIPTIONS.getMeasurement,
      inputSchema: GetMeasurementInput,
      execute: logged('getMeasurement', ctx),
    }),
    calculateRatio: tool({
      description: DESCRIPTIONS.calculateRatio,
      inputSchema: CalculateRatioInput,
      execute: logged('calculateRatio', ctx),
    }),
    updateScene: tool({
      description: DESCRIPTIONS.updateScene,
      inputSchema: UpdateSceneInput,
      execute: logged('updateScene', ctx),
    }),
  };
}

export type GuideTools = ReturnType<typeof buildTools>;
