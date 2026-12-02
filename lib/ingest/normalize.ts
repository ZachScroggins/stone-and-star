import {
  type CandidateCore,
  ClaimPayload,
  EventPayload,
  type ExtractedClaim,
  type ExtractedEvent,
  type ExtractedItem,
  type ExtractedLabel,
  type ExtractedMeasurement,
  LabelPayload,
  Locator,
  MeasurementPayload,
  STATED_UNITS,
  type StatedYear,
} from '@/lib/contracts/ingestion';
import { MEASUREMENT_PROPERTIES } from '@/lib/contracts/site';
import { fromBce, fromCe } from '@/lib/years';

import { normalizePassage } from './verify';

// Turns the model's items into normalized payloads. Deterministic code does all
// the arithmetic (units, eras); the model only copies what the passage states.
// Anything that doesn't check out becomes a validation error on the candidate,
// never a silent fix: the candidate is still stored for a reviewer to see.

/** What the run knows about the site, for checking slugs. */
export interface NormalizeContext {
  siteSlug: string;
  structureSlugs: ReadonlySet<string>;
  claimSlugs: ReadonlySet<string>;
}

/** The normalized candidate (kind and payload), or null when it failed validation. */
export type Normalized = { candidate: CandidateCore | null; errors: string[] };

/**
 * Numbers written in a passage: "146.6", "2,560" and "2560" all count; "2 560" (a
 * thin-space separator) reads as two numbers, so it fails safe.
 */
export function numbersIn(passage: string): number[] {
  const text = normalizePassage(passage);
  return [...text.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)].map((m) =>
    Number(m[0].replaceAll(',', ''))
  );
}

const statedIn = (quote: string, n: number) => numbersIn(quote).includes(n);

const toAstronomical = (y: StatedYear) => (y.era === 'BCE' ? fromBce(y.year) : fromCe(y.year));

function zodErrors(error: { issues: { path: PropertyKey[]; message: string }[] }): string[] {
  return error.issues.map((i) => `${i.path.map(String).join('.') || 'payload'}: ${i.message}`);
}

function checkStructure(slug: string | null, ctx: NormalizeContext, errors: string[]) {
  if (slug !== null && !ctx.structureSlugs.has(slug)) {
    errors.push(`Unknown structure "${slug}" for site ${ctx.siteSlug}`);
  }
}

function measurement(item: ExtractedMeasurement, ctx: NormalizeContext): Normalized {
  const errors: string[] = [];
  checkStructure(item.structureSlug, ctx, errors);
  const unit = STATED_UNITS[item.statedUnit];
  const canonical = MEASUREMENT_PROPERTIES[item.property].unit;
  if (unit.canonical !== canonical) {
    errors.push(`Unit ${item.statedUnit} doesn't fit ${item.property} (measured in ${canonical})`);
  }
  if (!statedIn(item.quote, item.statedValue)) {
    errors.push(`The value ${item.statedValue} does not appear in the quote`);
  }
  if (item.statedUncertainty !== null && !statedIn(item.quote, item.statedUncertainty)) {
    errors.push(`The uncertainty ${item.statedUncertainty} does not appear in the quote`);
  }
  const parsed = MeasurementPayload.safeParse({
    structureSlug: item.structureSlug,
    property: item.property,
    condition: item.condition,
    value: item.statedValue * unit.factor,
    ...(item.statedUncertainty !== null && { uncertainty: item.statedUncertainty * unit.factor }),
    ...(item.method?.trim() && { method: item.method.trim() }),
    stated: {
      value: item.statedValue,
      unit: item.statedUnit,
      ...(item.statedUncertainty !== null && { uncertainty: item.statedUncertainty }),
    },
  });
  if (!parsed.success) return { candidate: null, errors: [...errors, ...zodErrors(parsed.error)] };
  return {
    candidate: errors.length === 0 ? { kind: 'measurement', payload: parsed.data } : null,
    errors,
  };
}

function event(item: ExtractedEvent, ctx: NormalizeContext): Normalized {
  const errors: string[] = [];
  checkStructure(item.structureSlug, ctx, errors);
  const stated = {
    start: { year: item.startYear, era: item.startEra },
    end: { year: item.endYear, era: item.endEra },
  };
  for (const [label, y] of Object.entries(stated)) {
    if (!Number.isInteger(y.year) || y.year < 1) {
      errors.push(`The ${label} year ${y.year} is not a calendar year`);
    } else if (!statedIn(item.quote, y.year)) {
      errors.push(`The ${label} year ${y.year} does not appear in the quote`);
    }
  }
  if (errors.length > 0) return { candidate: null, errors };
  const parsed = EventPayload.safeParse({
    siteSlug: ctx.siteSlug,
    structureSlug: item.structureSlug,
    title: item.title.trim(),
    start: toAstronomical(stated.start),
    end: toAstronomical(stated.end),
    precision: item.precision,
    stated,
  });
  if (!parsed.success) return { candidate: null, errors: zodErrors(parsed.error) };
  return { candidate: { kind: 'event', payload: parsed.data }, errors };
}

function claim(item: ExtractedClaim, ctx: NormalizeContext): Normalized {
  const errors: string[] = [];
  checkStructure(item.structureSlug, ctx, errors);
  const parsed = ClaimPayload.safeParse({
    siteSlug: ctx.siteSlug,
    structureSlug: item.structureSlug,
    statement: item.statement.trim(),
    basis: item.basis,
    attributedTo: item.attributedTo.map((n) => n.trim()).filter(Boolean),
  });
  if (!parsed.success) return { candidate: null, errors: [...errors, ...zodErrors(parsed.error)] };
  return {
    candidate: errors.length === 0 ? { kind: 'claim', payload: parsed.data } : null,
    errors,
  };
}

function label(item: ExtractedLabel, ctx: NormalizeContext): Normalized {
  const errors: string[] = [];
  if (!ctx.claimSlugs.has(item.claimSlug)) errors.push(`Unknown claim "${item.claimSlug}"`);
  const parsed = LabelPayload.safeParse({
    claimSlug: item.claimSlug,
    reception: item.reception,
    basis: item.basis,
  });
  if (!parsed.success) return { candidate: null, errors: [...errors, ...zodErrors(parsed.error)] };
  return {
    candidate: errors.length === 0 ? { kind: 'label', payload: parsed.data } : null,
    errors,
  };
}

/** Normalize one item and check its locator. */
export function normalizeItem(extracted: ExtractedItem, ctx: NormalizeContext): Normalized {
  const result = (() => {
    switch (extracted.kind) {
      case 'measurement':
        return measurement(extracted.item, ctx);
      case 'event':
        return event(extracted.item, ctx);
      case 'claim':
        return claim(extracted.item, ctx);
      case 'label':
        return label(extracted.item, ctx);
    }
  })();
  const locator = Locator.safeParse(extracted.item.locator);
  if (!locator.success) {
    const locatorErrors = zodErrors(locator.error).map((e) => `locator.${e}`);
    return { candidate: null, errors: [...result.errors, ...locatorErrors] };
  }
  return result;
}
