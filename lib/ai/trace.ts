import type { SceneAction } from '@/lib/scene/actions';
import { formatYear } from '@/lib/years';

import type { GuardStatus, GuideToolCall } from './ui';

// Plain-language lines for the answer card's activity trace: what the guide did to
// answer, in the order it did it.

export type TraceKind = 'check' | 'data' | 'scene';

export interface TraceLine {
  id: string;
  kind: TraceKind;
  status: 'running' | 'done' | 'error';
  text: string;
}

export type Names = (slug: string) => string;

const fmt = (x: number) =>
  Math.abs(x) >= 100
    ? Math.round(x).toLocaleString('en-US')
    : Number(x.toPrecision(5)).toLocaleString('en-US');

const pct = (x: number) => `${Number((Math.abs(x) * 100).toPrecision(2))} %`;

export function guardLine(status: GuardStatus): TraceLine {
  const text = {
    checking: 'Checking the question is about ancient sites',
    passed: 'Checked the question is about ancient sites',
    declined: 'Declined: the question is outside what the guide covers',
    skipped: 'Topic check unavailable, so the guide answered anyway',
  }[status];
  return {
    id: 'guard',
    kind: 'check',
    status: status === 'checking' ? 'running' : 'done',
    text,
  };
}

const LAYER_NAMES: Record<string, string> = {
  dimensions: 'dimensions',
  alignment: 'alignment lines',
  skyDome: 'the sky',
  labels: 'labels',
  constellations: 'constellations',
};

/** One scene action in a few words. */
export function describeAction(action: SceneAction, names: Names): string {
  switch (action.type) {
    case 'focusCamera':
      return `focused on ${names(action.anchor)}`;
    case 'highlight':
      return action.targets.length
        ? `highlighted ${action.targets.map(names).join(' and ')}`
        : 'cleared highlights';
    case 'setEpoch':
      return `set the year to ${formatYear(action.year)}`;
    case 'setLayer':
      return `${action.on ? 'showed' : 'hid'} ${LAYER_NAMES[action.layer] ?? action.layer}`;
    case 'selectTarget':
      return `selected ${names(action.targetKey)}`;
    case 'openPanel':
      return `opened the ${action.tab} tab`;
    case 'setSkyTime':
      return 'changed the time of day';
    case 'setModelCondition':
      return action.condition === 'as_built'
        ? 'showed the pyramids as built'
        : 'showed the pyramids as they survive';
    case 'setView':
      return action.view === 'sky' ? 'switched to sky view' : 'switched to the overview';
    case 'setStandpoint':
      return action.standpoint ? 'moved where you stand' : 'returned to the default standpoint';
    case 'openExplorer':
      return 'opened the coincidence explorer';
    case 'closeExplorer':
      return 'closed the coincidence explorer';
    case 'setExplorer':
      return 'changed the explorer’s search';
  }
}

function input<T>(call: GuideToolCall): Partial<T> {
  return (call.input && typeof call.input === 'object' ? call.input : {}) as Partial<T>;
}

export function toolLine(call: GuideToolCall, names: Names): TraceLine {
  const base = { id: call.id, status: call.status };
  switch (call.name) {
    case 'searchEvidence': {
      const q = input<{ query: string }>(call).query;
      const what = q ? `the records for “${q}”` : 'the records';
      if (call.status === 'error')
        return { ...base, kind: 'data', text: `Searching ${what} failed` };
      return {
        ...base,
        kind: 'data',
        text: call.output
          ? `Searched ${what}: ${call.output.results.length} found`
          : `Searching ${what}`,
      };
    }
    case 'getMeasurement': {
      const i = input<{ structure: string; property: string }>(call);
      const structure =
        call.output?.structure?.name ?? (i.structure ? names(i.structure) : 'a structure');
      const what = `${structure}${i.property ? ` ${i.property.replaceAll('-', ' ')}` : ' measurements'}`;
      if (call.status === 'error')
        return { ...base, kind: 'data', text: `Looking up ${what} failed` };
      return { ...base, kind: 'data', text: `${call.output ? 'Looked up' : 'Looking up'} ${what}` };
    }
    case 'calculateRatio': {
      if (call.status === 'error')
        return { ...base, kind: 'data', text: 'Calculating a ratio failed' };
      const o = call.output;
      if (!o) return { ...base, kind: 'data', text: 'Calculating a ratio' };
      if (!o.ok || o.value === null) {
        return { ...base, kind: 'data', text: 'Tried a ratio the data can’t give' };
      }
      const t = o.target;
      const tail = t ? `, ${pct(t.offset)} from ${fmt(t.target)}` : '';
      return {
        ...base,
        kind: 'data',
        text: `Calculated ${o.numerator.label} ÷ ${o.denominator.label} = ${fmt(o.value)}${tail}`,
      };
    }
    case 'updateScene': {
      if (call.status === 'error')
        return { ...base, kind: 'scene', text: 'Changing the scene failed' };
      const o = call.output;
      if (!o) return { ...base, kind: 'scene', text: 'Changing the scene' };
      const parts = o.applied.map((a) => describeAction(a, names));
      const skipped = o.rejected.length ? ` (${o.rejected.length} change skipped)` : '';
      const text = parts.length
        ? `${parts.join(', ').replace(/^./, (c) => c.toUpperCase())}${skipped}`
        : `Left the scene as it was${skipped}`;
      return { ...base, kind: 'scene', text };
    }
  }
}
