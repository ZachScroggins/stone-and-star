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
 * thin-space separator) reads as two numbers, so it fails safe. A number written
 * against another numeric character ("3½", "10²", "5①") is skipped: its digits alone
 * aren't the stated value.
 */
export function numbersIn(passage: string): number[] {
  const text = normalizePassage(passage);
  const numeric = /\p{N}/u;
  return [...text.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)]
    .filter((m) => {
      const before = text.slice(0, m.index).at(-1) ?? '';
      const after = text.charAt(m.index + m[0].length);
      return !numeric.test(before) && !numeric.test(after);
    })
    .map((m) => Number(m[0].replaceAll(',', '')));
}

const statedIn = (quote: string, n: number) => numbersIn(quote).includes(n);

/** Decimal places in a number's shortest form ("146.6" has 1, "1e-7" has 7). */
function decimalPlaces(n: number): number {
  const [mantissa, exponent] = String(n).split('e');
  const places = mantissa.split('.')[1]?.length ?? 0;
  return Math.max(0, places - Number(exponent ?? 0));
}

/**
 * A stated value times an exact unit factor, without binary floating-point noise:
 * 115 cm is 1.15 m, not 1.1500000000000001. Both are decimals, so the product has at
 * most the sum of their decimal places.
 */
export function convertStated(value: number, factor: number): number {
  const places = decimalPlaces(value) + decimalPlaces(factor);
  return places > 20 ? value * factor : Number((value * factor).toFixed(places));
}

/** "BCE", "BC", "B.C.", "B.C.E." (not inside a word). */
const BCE_MARK = /(?<![\p{L}\p{N}.])B\.? ?C\.?(?: ?E\.?)?(?!\p{L})/u;
/** "CE", "C.E.", "AD", "A.D." (not inside a word, and not the "C.E." of "B.C.E."). */
const CE_MARK = /(?<![\p{L}\p{N}.])(?:C\.? ?E\.?|A\.? ?D\.?)(?!\p{L})/u;

/**
 * Whether the quote supports the era the model gave: a BCE year needs a BCE marker
 * in the quote; a CE year can't come from a quote that marks BCE and never CE. An era
 * slip moves a date by thousands of years and passes every other check, so it is an
 * error, not a guess.
 */
function eraError(label: string, y: StatedYear, quote: string): string | null {
  const text = normalizePassage(quote);
  const bce = BCE_MARK.test(text);
  if (y.era === 'BCE' && !bce) {
    return `The ${label} year ${y.year} is given as BCE, but the quote has no BCE or BC`;
  }
  if (y.era === 'CE' && bce && !CE_MARK.test(text)) {
    return `The ${label} year ${y.year} is given as CE, but the quote dates it BCE`;
  }
  return null;
}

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
    value: convertStated(item.statedValue, unit.factor),
    ...(item.statedUncertainty !== null && {
      uncertainty: convertStated(item.statedUncertainty, unit.factor),
    }),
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
    } else {
      const era = eraError(label, y, item.quote);
      if (era) errors.push(era);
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
