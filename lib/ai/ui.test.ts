import { describe, expect, it } from 'vitest';

import { describeAction, guardLine, toolLine } from './trace';
import { guideToolCalls, type GuideUIMessage } from './ui';

const scene = { applied: [{ type: 'setEpoch', year: -2560 }], rejected: [] };

const message = (parts: unknown[]) =>
  ({ id: 'a1', role: 'assistant', parts }) as unknown as GuideUIMessage;

describe('guideToolCalls', () => {
  it('reads static tool parts from the API path', () => {
    const [call] = guideToolCalls(
      message([
        {
          type: 'tool-updateScene',
          toolCallId: 't1',
          state: 'output-available',
          input: { actions: scene.applied },
          output: scene,
        },
      ])
    );
    expect(call).toMatchObject({ id: 't1', name: 'updateScene', status: 'done', output: scene });
  });

  it('reads MCP tool parts from the local path, unwrapping text content', () => {
    const calls = guideToolCalls(
      message([
        {
          type: 'dynamic-tool',
          toolName: 'mcp__stone-and-star__updateScene',
          toolCallId: 't2',
          state: 'output-available',
          input: {},
          output: [{ type: 'text', text: JSON.stringify(scene) }],
        },
        {
          type: 'dynamic-tool',
          toolName: 'mcp__stone-and-star__searchEvidence',
          toolCallId: 't3',
          state: 'input-available',
          input: { query: 'sphinx' },
        },
      ])
    );
    expect(calls.map((c) => [c.name, c.status])).toEqual([
      ['updateScene', 'done'],
      ['searchEvidence', 'running'],
    ]);
    expect(calls[0].output).toEqual(scene);
  });

  it('ignores other tools and marks outputs that break the contract as errors', () => {
    const calls = guideToolCalls(
      message([
        { type: 'dynamic-tool', toolName: 'Bash', toolCallId: 'x', state: 'output-available' },
        {
          type: 'tool-updateScene',
          toolCallId: 't4',
          state: 'output-available',
          output: { applied: 'nope' },
        },
        { type: 'text', text: 'hi' },
      ])
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].status).toBe('error');
  });
});

describe('trace lines', () => {
  const names = (slug: string) => ({ 'great-pyramid-center': 'Great Pyramid' })[slug] ?? slug;

  it('describes the guard', () => {
    expect(guardLine('checking').status).toBe('running');
    expect(guardLine('declined').text).toMatch(/outside/);
  });

  it('describes scene changes in plain words, with BCE years', () => {
    expect(describeAction({ type: 'setEpoch', year: -2560 }, names)).toBe(
      'set the year to 2561 BCE'
    );
    expect(describeAction({ type: 'focusCamera', anchor: 'great-pyramid-center' }, names)).toBe(
      'focused on Great Pyramid'
    );
  });

  it('summarises a search and a ratio test', () => {
    const search = toolLine(
      {
        id: 's',
        name: 'searchEvidence',
        status: 'done',
        input: { query: 'sphinx age' },
        output: { results: [], sources: [], notes: [] },
      },
      names
    );
    expect(search.text).toBe('Searched the records for “sphinx age”: 0 found');
    const ratio = toolLine(
      {
        id: 'r',
        name: 'calculateRatio',
        status: 'done',
        input: {},
        output: {
          ok: true,
          numerator: { label: 'Polar radius', value: 6356752 },
          denominator: { label: 'height', value: 146.6 },
          value: 43361.2,
          target: {
            target: 43200,
            offset: 0.00373,
            chanceIfNamedInAdvance: 0.003,
            chanceInFullSearch: 0.4,
            candidatesSearched: 134,
          },
          assumptions: [],
          notes: [],
        },
      },
      names
    );
    expect(ratio.text).toBe('Calculated Polar radius ÷ height = 43,361, 0.37 % from 43,200');
    expect(ratio.kind).toBe('data');
  });
});
