import type { z } from 'zod';

import type { PatternTerm } from '@/lib/contracts/coincidence';
import { LENGTH_QUANTITIES, type LengthQuantity } from '@/lib/contracts/coincidence';
import { MEASUREMENT_PROPERTIES, type Measurement, type Structure } from '@/lib/contracts/site';
import type {
  CalculateRatioInput,
  CalculateRatioOutput,
  EvidenceRecord,
  GetMeasurementInput,
  GetMeasurementOutput,
  SearchEvidenceInput,
  SearchEvidenceOutput,
  SourceRef,
  UpdateSceneInput,
  UpdateSceneOutput,
} from '@/lib/contracts/tools';
import type { SiteData } from '@/lib/data/types';
import {
  analyze,
  enumerateCandidates,
  fullSpace,
  lengthsFrom,
  TARGET_FAMILIES,
  testPattern,
} from '@/lib/facts/coincidence';
import {
  BASIS_LABELS,
  CONDITION_LABELS,
  formatYearRange,
  LENGTH_LABELS,
  RECEPTION_LABELS,
} from '@/lib/facts/format';
import type { SceneAction } from '@/lib/scene/actions';

// Tool handlers: plain async functions over a SiteData. The AI SDK tools (API path)
// and the MCP server (local Claude Code path) both call these, so the two paths
// answer identically. Deterministic code does all the math here; the model only
// explains the results.

export interface ToolContext {
  data: SiteData;
  siteSlug: string;
}

const PLACEHOLDER_NOTE =
  'Every record marked unverified is a placeholder that has not been checked against a source. Say so plainly and do not present it as established.';
const NO_PASSAGES_NOTE =
  'No verified source passages exist yet. Cite sources by title and author only; never quote or paraphrase them as if read.';

// ── Shared lookups ──────────────────────────────────────────────────────────────

async function loadStructures(ctx: ToolContext) {
  const structures = await ctx.data.listStructures(ctx.siteSlug);
  const name = (slug: string | null) =>
    (slug && structures.find((s) => s.slug === slug)?.name) ?? null;
  return { structures, name };
}

async function loadMeasurements(ctx: ToolContext, structures: Structure[]) {
  const lists = await Promise.all(structures.map((s) => ctx.data.getMeasurements(s.slug)));
  return lists.flat();
}

function toSourceRefs(sources: Awaited<ReturnType<SiteData['listSources']>>): SourceRef[] {
  return sources.map((s) => ({
    slug: s.slug,
    title: s.title,
    authors: s.authors,
    url: s.url,
    type: s.type,
    unverified: s.unverified,
  }));
}

// ── searchEvidence ──────────────────────────────────────────────────────────────

const STOPWORDS = new Set(
  'a an and are as at be by did do does for from had has have how in is it its of on or that the this to was were what when where which who why with'.split(
    ' '
  )
);

/** Lowercase words without accents, stopwords or a plural -s. */
export function tokenize(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map((t) => (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t));
}

interface Indexed {
  record: EvidenceRecord;
  tokens: Set<string>;
  titleTokens: Set<string>;
}

function matches(tokens: Set<string>, q: string) {
  if (tokens.has(q)) return true;
  if (q.length < 4) return false;
  for (const t of tokens) if (t.startsWith(q)) return true;
  return false;
}

/** Distinct query words found in the record, plus a bonus for words in its title. */
export function scoreRecord(item: Pick<Indexed, 'tokens' | 'titleTokens'>, query: string[]) {
  let score = 0;
  for (const q of new Set(query)) {
    if (matches(item.tokens, q)) score += 1;
    if (matches(item.titleTokens, q)) score += 0.5;
  }
  return score;
}

function index(record: EvidenceRecord, extra: string[] = []): Indexed {
  return {
    record,
    tokens: new Set(tokenize([record.title, record.text, ...extra].join(' '))),
    titleTokens: new Set(tokenize(record.title)),
  };
}

async function buildEvidenceIndex(ctx: ToolContext): Promise<Indexed[]> {
  const { data, siteSlug } = ctx;
  const { structures, name } = await loadStructures(ctx);
  const [claims, questions, timeline, alignments, patterns, references, measurements] =
    await Promise.all([
      data.listClaims(siteSlug),
      data.listQuestions(siteSlug),
      data.listTimeline(siteSlug),
      data.listAlignments(siteSlug),
      data.listPatterns(siteSlug),
      data.listReferenceQuantities(),
      loadMeasurements(ctx, structures),
    ]);
  const proponents = await data.listProponents([
    ...new Set(claims.flatMap((c) => c.proponentSlugs)),
  ]);
  const proponentName = (slug: string) => proponents.find((p) => p.slug === slug)?.name ?? slug;
  const claimSources = (slug: string | null) =>
    (slug && claims.find((c) => c.slug === slug)?.sourceSlugs) || [];
  const structureWords = (slug: string | null) => [name(slug) ?? ''];
  const termLabel = (t: PatternTerm) =>
    t.kind === 'reference'
      ? (references.find((r) => r.slug === t.slug)?.name ?? t.slug)
      : `${name(t.structureSlug) ?? t.structureSlug} ${LENGTH_LABELS[t.length]} (${CONDITION_LABELS[t.condition].toLowerCase()})`;

  const items: Indexed[] = [];

  for (const c of claims) {
    const by = c.proponentSlugs.length
      ? c.proponentSlugs.map(proponentName).join(', ')
      : (c.heldBy ?? 'not recorded');
    const text = [
      c.statement,
      `Reception: ${RECEPTION_LABELS[c.reception]}. Basis: ${BASIS_LABELS[c.basis]}.`,
      c.side ? `Side: ${c.side}.` : '',
      `Argued by: ${by}.`,
      c.evidenceCited.length ? `Evidence its supporters cite: ${c.evidenceCited.join('; ')}.` : '',
      c.limits.length ? `Limits and objections: ${c.limits.join('; ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    items.push(
      index(
        {
          kind: 'claim',
          slug: c.slug,
          title: c.statement,
          text,
          reception: c.reception,
          basis: c.basis,
          side: c.side ?? undefined,
          structureSlug: c.structureSlug,
          sourceSlugs: c.sourceSlugs,
          unverified: c.unverified,
        },
        structureWords(c.structureSlug)
      )
    );
  }

  for (const q of questions) {
    const answers = claims.filter((c) => c.questionSlug === q.slug);
    const text = [
      q.agreements.length ? `Both sides agree: ${q.agreements.join('; ')}.` : '',
      q.differences.length ? `Where they differ: ${q.differences.join('; ')}.` : '',
      q.whatWouldSettleIt.length ? `What would settle it: ${q.whatWouldSettleIt.join('; ')}.` : '',
      answers.length
        ? `Answers: ${answers.map((a) => `${a.statement} (${a.slug})`).join('; ')}.`
        : '',
    ]
      .filter(Boolean)
      .join(' ');
    items.push(
      index({
        kind: 'question',
        slug: q.slug,
        title: q.title,
        text,
        structureSlug: null,
        sourceSlugs: [...new Set(answers.flatMap((a) => a.sourceSlugs))],
        unverified: q.unverified,
      })
    );
  }

  for (const e of timeline) {
    const others = e.alternatives.map(
      (a) => `${a.label}: ${formatYearRange(a.start, a.end, a.precision)}`
    );
    const text = [
      `Dated ${formatYearRange(e.start, e.end, e.precision)}.`,
      others.length ? `Other datings: ${others.join('; ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    items.push(
      index(
        {
          kind: 'timeline',
          slug: e.slug,
          title: e.title,
          text,
          structureSlug: e.structureSlug,
          sourceSlugs: [
            ...new Set([
              ...e.sourceSlugs,
              ...e.alternatives.flatMap((a) => (a.sourceSlug ? [a.sourceSlug] : [])),
            ]),
          ],
          unverified: e.unverified,
        },
        structureWords(e.structureSlug)
      )
    );
  }

  for (const a of alignments) {
    const axis = a.kind === 'culmination' ? 'altitude' : 'azimuth';
    const text = `${a.axisLabel} (${axis} ${a.axisDeg}° ± ${a.axisUncertaintyDeg}°) proposed to point at the ${a.kind} of ${a.targetName} around ${formatYearRange(a.epochStart, a.epochEnd, 'approximate')}. Whether it holds is computed in the Sky tab.`;
    items.push(
      index(
        {
          kind: 'alignment',
          slug: a.slug,
          title: a.title,
          text,
          structureSlug: a.structureSlug,
          sourceSlugs: claimSources(a.claimSlug),
          unverified: a.unverified,
        },
        [...structureWords(a.structureSlug), a.targetName, 'shaft star align']
      )
    );
  }

  for (const p of patterns) {
    const text = `${termLabel(p.numerator)} ÷ ${termLabel(p.denominator)} is claimed to be about ${p.target.toLocaleString('en-US')}. Test it with calculateRatio or the coincidence explorer.`;
    const structure = p.denominator.kind === 'length' ? p.denominator.structureSlug : null;
    items.push(
      index(
        {
          kind: 'pattern',
          slug: p.slug,
          title: p.title,
          text,
          structureSlug: structure,
          sourceSlugs: claimSources(p.claimSlug),
          unverified: p.unverified,
        },
        [...structureWords(structure), 'ratio coincidence number']
      )
    );
  }

  for (const m of measurements) {
    const prop = MEASUREMENT_PROPERTIES[m.property];
    const title = `${name(m.structureSlug) ?? m.structureSlug}: ${prop.label.toLowerCase()} (${CONDITION_LABELS[m.condition].toLowerCase()})`;
    const unc = m.uncertainty !== undefined ? ` ± ${m.uncertainty}` : '';
    items.push(
      index(
        {
          kind: 'measurement',
          slug: m.slug,
          title,
          text: `${m.value}${unc} ${prop.unit === 'deg' ? '°' : prop.unit}.${m.method ? ` Method: ${m.method}.` : ''}`,
          structureSlug: m.structureSlug,
          sourceSlugs: [],
          unverified: m.unverified,
        },
        ['measurement size dimension']
      )
    );
  }

  for (const p of proponents) {
    const argued = claims.filter((c) => c.proponentSlugs.includes(p.slug));
    items.push(
      index({
        kind: 'proponent',
        slug: p.slug,
        title: p.name,
        text: `${p.description}${argued.length ? ` Argues: ${argued.map((c) => c.statement).join('; ')}.` : ''}`,
        structureSlug: null,
        sourceSlugs: [...new Set(argued.flatMap((c) => c.sourceSlugs))],
        unverified: p.unverified,
      })
    );
  }

  return items;
}

const KIND_ORDER = [
  'question',
  'claim',
  'timeline',
  'alignment',
  'pattern',
  'measurement',
  'proponent',
];

export async function searchEvidence(
  input: z.output<typeof SearchEvidenceInput>,
  ctx: ToolContext
): Promise<SearchEvidenceOutput> {
  const query = tokenize(input.query);
  const all = await buildEvidenceIndex(ctx);
  const ranked = all
    .filter((i) => !input.kinds || input.kinds.includes(i.record.kind))
    .map((i) => ({ i, score: scoreRecord(i, query) }))
    .filter((r) => r.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        KIND_ORDER.indexOf(a.i.record.kind) - KIND_ORDER.indexOf(b.i.record.kind)
    )
    .slice(0, input.limit ?? 6)
    .map((r) => r.i.record);

  const sourceSlugs = [...new Set(ranked.flatMap((r) => r.sourceSlugs))];
  const sources = toSourceRefs(sourceSlugs.length ? await ctx.data.listSources(sourceSlugs) : []);
  const notes: string[] = [];
  if (ranked.length === 0) {
    notes.push(
      'Nothing in the database matched. Say the site has no record on this rather than answering from memory.'
    );
  }
  if (ranked.some((r) => r.unverified) || sources.some((s) => s.unverified))
    notes.push(PLACEHOLDER_NOTE);
  if (ranked.length) notes.push(NO_PASSAGES_NOTE);
  return { results: ranked, sources, notes };
}

// ── getMeasurement ──────────────────────────────────────────────────────────────

const DERIVED_HOW: Partial<Record<LengthQuantity, string>> = {
  perimeter: '4 × base side',
  'half-base': 'base side ÷ 2',
  'base-diagonal': 'base side × √2',
  'slant-height': '√(height² + half base²)',
};

export async function getMeasurement(
  input: z.output<typeof GetMeasurementInput>,
  ctx: ToolContext
): Promise<GetMeasurementOutput> {
  const { structures } = await loadStructures(ctx);
  const wanted = input.structure.toLowerCase();
  const structure =
    structures.find((s) => s.slug === wanted) ??
    structures.find((s) => s.slug.includes(wanted) || s.name.toLowerCase().includes(wanted));
  if (!structure) {
    return {
      structure: null,
      measurements: [],
      notes: [
        `No structure "${input.structure}". Known: ${structures.map((s) => s.slug).join(', ')}.`,
      ],
    };
  }

  const stored = await ctx.data.getMeasurements(structure.slug);
  const byCondition = (m: { condition: Measurement['condition'] }) =>
    !input.condition || m.condition === input.condition;
  const property = input.property?.toLowerCase();
  const isDerived = (p: string): p is LengthQuantity =>
    (LENGTH_QUANTITIES as readonly string[]).includes(p) && p in DERIVED_HOW;

  const measurements: GetMeasurementOutput['measurements'] = stored
    .filter((m) => (!property || m.property === property) && byCondition(m))
    .map((m) => ({
      slug: m.slug,
      property: m.property,
      label: MEASUREMENT_PROPERTIES[m.property].label,
      condition: m.condition,
      value: m.value,
      unit: MEASUREMENT_PROPERTIES[m.property].unit,
      uncertainty: m.uncertainty,
      unverified: m.unverified,
    }));

  if (property && isDerived(property)) {
    for (const l of lengthsFrom(stored)) {
      if (l.length !== property || !byCondition(l)) continue;
      measurements.push({
        slug: `${structure.slug}-${l.length}-${l.condition.replace('_', '-')}`,
        property: l.length,
        label: `${LENGTH_LABELS[l.length]} (derived: ${DERIVED_HOW[l.length]})`,
        condition: l.condition,
        value: Number(l.value.toFixed(4)),
        unit: 'm',
        derived: true,
        unverified: l.unverified,
      });
    }
  }

  const notes: string[] = [];
  if (measurements.length === 0) {
    const have = [...new Set(stored.map((m) => `${m.property} (${m.condition})`))];
    notes.push(
      `No ${property ?? 'measurements'}${input.condition ? ` in condition ${input.condition}` : ''} for ${structure.name}. Stored: ${have.join(', ') || 'none'}.`
    );
  }
  if (measurements.some((m) => m.derived)) {
    notes.push('Derived lengths assume a square base and are computed, not measured.');
  }
  if (measurements.some((m) => m.unverified)) notes.push(PLACEHOLDER_NOTE);
  return { structure: { slug: structure.slug, name: structure.name }, measurements, notes };
}

// ── calculateRatio ──────────────────────────────────────────────────────────────

export async function calculateRatio(
  input: z.output<typeof CalculateRatioInput>,
  ctx: ToolContext
): Promise<CalculateRatioOutput> {
  const { structures, name } = await loadStructures(ctx);
  const [measurements, references] = await Promise.all([
    loadMeasurements(ctx, structures),
    ctx.data.listReferenceQuantities(),
  ]);
  const lengths = lengthsFrom(measurements);

  const describe = (t: PatternTerm) => {
    if (t.kind === 'reference') {
      const r = references.find((x) => x.slug === t.slug);
      return {
        label: r ? `${r.name} (${r.definition})` : t.slug,
        value: r?.value ?? null,
        unverified: r?.unverified ?? false,
        missing: r
          ? null
          : `No reference constant "${t.slug}". Known: ${references.map((x) => x.slug).join(', ')}.`,
      };
    }
    const l = lengths.find(
      (x) =>
        x.structureSlug === t.structureSlug && x.length === t.length && x.condition === t.condition
    );
    return {
      label: `${name(t.structureSlug) ?? t.structureSlug} ${LENGTH_LABELS[t.length]} (${CONDITION_LABELS[t.condition].toLowerCase()})`,
      value: l?.value ?? null,
      unverified: l?.unverified ?? false,
      missing: l
        ? null
        : `No ${LENGTH_LABELS[t.length]} for "${t.structureSlug}" in condition ${t.condition}.`,
    };
  };

  const n = describe(input.numerator);
  const d = describe(input.denominator);
  const assumptions = [
    'Lengths in metres. Perimeter, half base, diagonal and slant height assume a square base.',
  ];
  const notes = [n.missing, d.missing].filter((x): x is string => x !== null);
  if (n.value === null || d.value === null) {
    return {
      ok: false,
      numerator: { label: n.label, value: n.value },
      denominator: { label: d.label, value: d.value },
      value: null,
      target: null,
      assumptions,
      notes,
    };
  }

  const value = n.value / d.value;
  let target: CalculateRatioOutput['target'] = null;
  if (input.target !== undefined) {
    const test = testPattern(
      { numerator: input.numerator, denominator: input.denominator, target: input.target },
      lengths,
      references
    )!;
    const tolerance = Math.min(Math.max(test.tolerance, 1e-4), 0.1);
    const candidates = enumerateCandidates(lengths, references, fullSpace(lengths, references));
    const searched = analyze(candidates, [input.target], { tolerance, shiftDecimal: true });
    target = {
      target: input.target,
      offset: test.offset,
      chanceIfNamedInAdvance: test.chanceAlone,
      chanceInFullSearch: searched.chanceOfAnyMatch,
      candidatesSearched: searched.candidates,
    };
    assumptions.push(
      'Chance model: a ratio’s leading digits are spread evenly on a log scale (Benford), so the chance of landing within ±x % of a number is that window’s share of a decade.',
      `chanceInFullSearch is the chance that at least one of the ${searched.candidates} constant ÷ length and length ÷ length ratios the data offers lands this close to ${input.target.toLocaleString('en-US')} (or the same digits with the decimal point moved). It is about this one number, not any round number.`
    );
    notes.push(
      'Explain both chances: one ratio named before measuring, and a search of many ratios after the fact. Do not call the pattern proof or coincidence; give the numbers.'
    );
  }
  if (n.unverified || d.unverified) notes.push(PLACEHOLDER_NOTE);
  return {
    ok: true,
    numerator: { label: n.label, value: n.value },
    denominator: { label: d.label, value: d.value },
    value,
    target,
    assumptions,
    notes,
  };
}

// ── updateScene ─────────────────────────────────────────────────────────────────

/**
 * Checks scene actions against the site's data. The browser applies `applied`
 * through the same scene store the UI uses; unknown slugs never reach it.
 */
export async function updateScene(
  input: z.output<typeof UpdateSceneInput>,
  ctx: ToolContext
): Promise<UpdateSceneOutput> {
  const [{ structures }, anchors, patterns, references] = await Promise.all([
    loadStructures(ctx),
    ctx.data.listAnchors(ctx.siteSlug),
    ctx.data.listPatterns(ctx.siteSlug),
    ctx.data.listReferenceQuantities(),
  ]);
  const structureSlugs = new Set(structures.map((s) => s.slug));
  const anchorSlugs = new Set(anchors.map((a) => a.slug));
  const targetSlugs = new Set(['claim', ...TARGET_FAMILIES.map((f) => f.slug)]);
  const referenceSlugs = new Set(references.map((r) => r.slug));

  const applied: SceneAction[] = [];
  const rejected: UpdateSceneOutput['rejected'] = [];
  const reject = (action: SceneAction, reason: string) => rejected.push({ action, reason });
  const unknown = (values: string[] | undefined, known: Set<string>) =>
    (values ?? []).filter((v) => !known.has(v));

  for (const action of input.actions) {
    switch (action.type) {
      case 'focusCamera': {
        if (anchorSlugs.has(action.anchor)) {
          applied.push(action);
          break;
        }
        // A structure slug focuses its centre anchor.
        const centre = anchors.find(
          (a) => a.structureSlug === action.anchor && a.kind === 'structure-center'
        );
        if (centre) applied.push({ type: 'focusCamera', anchor: centre.slug });
        else reject(action, `Unknown anchor. Known: ${[...anchorSlugs].join(', ')}.`);
        break;
      }
      case 'highlight': {
        const bad = unknown(action.targets, new Set([...structureSlugs, ...anchorSlugs]));
        if (bad.length)
          reject(
            action,
            `Unknown targets: ${bad.join(', ')}. Known structures: ${[...structureSlugs].join(', ')}.`
          );
        else applied.push(action);
        break;
      }
      case 'openExplorer': {
        if (action.pattern && !patterns.some((p) => p.slug === action.pattern)) {
          reject(
            action,
            `Unknown pattern. Known: ${patterns.map((p) => p.slug).join(', ') || 'none'}.`
          );
        } else applied.push(action);
        break;
      }
      case 'setExplorer': {
        const s = action.settings;
        const bad = [
          ...unknown(s.structures, structureSlugs),
          ...unknown(s.references, referenceSlugs),
          ...unknown(s.targets, targetSlugs),
        ];
        if (bad.length) reject(action, `Unknown slugs: ${bad.join(', ')}.`);
        else applied.push(action);
        break;
      }
      case 'openPanel':
        // The guide opens a tab to show it: a size-less open must not stay collapsed.
        applied.push({ ...action, size: action.size ?? 'phone' });
        break;
      default:
        applied.push(action);
    }
  }
  return { applied, rejected };
}
