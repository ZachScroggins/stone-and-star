import type { Verification } from '@/lib/contracts/ingestion';

// Passage verification: a quote passes only if it appears verbatim in the stored
// source snapshot. This is what catches fabricated or "improved" citations, so it is
// strict on purpose. There is no fuzzy matching, no case folding and no ellipsis
// handling. Both the quote and the snapshot go through the same normalization, which
// only undoes differences in how identical text gets encoded:
//
//   1. Unicode NFKC, applied to each base character together with its combining
//      marks (so "e" + U+0301 matches "é"; ligatures like "ﬁ" become "fi").
//      Except: a character that is not itself a decimal digit but whose NFKC form
//      contains one (superscripts "²", fractions "½", circled "①", "㎡") only gets
//      NFC. NFKC would read "3½" as "31⁄2" and "10²" as "102", so a quote with a
//      changed number would verify.
//   2. Removed: soft hyphen (U+00AD), zero-width space (U+200B), word joiner
//      (U+2060) and byte-order mark (U+FEFF).
//   3. Curly single quotes and apostrophes ‘ ’ ‚ ‛ become ', curly double quotes
//      “ ” „ ‟ become ".
//   4. Dashes U+2010–U+2015 and the minus sign U+2212 become "-" (NFKC already maps
//      the small, fullwidth and non-breaking variants onto these).
//   5. Every run of whitespace (spaces, tabs, line breaks, NBSP) becomes one space;
//      leading and trailing whitespace is dropped.
//
// A match must also start and end on word boundaries, and must not cut a number
// short ("14" never matches inside "146" or "14.6"). A word broken by a visible
// hyphen at a line end ("pyra-\nmid") does not match "pyramid": that would need
// guessing. Quotes shorter than MIN_QUOTE_LENGTH characters (after normalization)
// fail, since they would match almost anywhere.
//
// Spans are offsets into the original snapshot text, as JavaScript string (UTF-16)
// indices: `text.slice(charStart, charEnd)` is the passage as stored.

/** Bump when the normalization rules change, so stored results say which rules applied. */
// v2: no NFKC for characters that would turn into digits (rule 1).
export const NORMALIZATION_VERSION = 2;
export const MIN_QUOTE_LENGTH = 12;

const REMOVED = /[­​⁠﻿]/gu;
const SINGLE_QUOTES = /[‘’‚‛]/gu;
const DOUBLE_QUOTES = /[“”„‟]/gu;
const DASHES = /[‐-―−]/gu;
const WHITESPACE = /^\s$/u;
/** A base character with its combining marks, or stray marks at the start. */
const CLUSTER = /\P{M}\p{M}*|\p{M}+/gu;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const DIGIT = /\p{Nd}/u;

/** Normalized text plus, for each of its UTF-16 units, the original span it came from. */
export interface NormalizedText {
  text: string;
  starts: number[];
  ends: number[];
}

/** NFKC, unless it would make digits out of a character that isn't one (rule 1). */
function compatibilityFold(s: string): string {
  const nfkc = s.normalize('NFKC');
  return DIGIT.test(nfkc) && !DIGIT.test(s) ? s.normalize('NFC') : nfkc;
}

function fold(s: string): string {
  return compatibilityFold(s)
    .replace(SINGLE_QUOTES, "'")
    .replace(DOUBLE_QUOTES, '"')
    .replace(DASHES, '-');
}

/** Apply the normalization above, keeping a map back to the original offsets. */
export function normalizeWithMap(input: string): NormalizedText {
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let pendingSpace: { start: number; end: number } | null = null;

  const push = (chars: string, start: number, end: number) => {
    text += chars;
    for (let i = 0; i < chars.length; i++) {
      starts.push(start);
      ends.push(end);
    }
  };

  for (const match of input.matchAll(CLUSTER)) {
    const start = match.index;
    const end = start + match[0].length;
    const folded = fold(match[0].replace(REMOVED, ''));
    for (const char of folded) {
      if (WHITESPACE.test(char)) {
        if (pendingSpace) pendingSpace.end = end;
        else pendingSpace = { start, end };
        continue;
      }
      if (pendingSpace) {
        if (text.length > 0) push(' ', pendingSpace.start, pendingSpace.end);
        pendingSpace = null;
      }
      push(char, start, end);
    }
  }
  return { text, starts, ends };
}

/** The normalized form alone (for quotes and comparisons). */
export function normalizePassage(input: string): string {
  return normalizeWithMap(input).text;
}

/** The code point ending at UTF-16 index `i` (a whole surrogate pair), or ''. */
function charBefore(s: string, i: number): string {
  if (i <= 0) return '';
  const unit = s.charCodeAt(i - 1);
  return unit >= 0xdc00 && unit <= 0xdfff && i >= 2 ? s.slice(i - 2, i) : s.slice(i - 1, i);
}

/** The code point starting at UTF-16 index `i`, or ''. */
function charAt(s: string, i: number): string {
  return i >= s.length ? '' : String.fromCodePoint(s.codePointAt(i) ?? 0);
}

/**
 * True when `text[start, end)` doesn't start or end inside a word or a number:
 * no letter or digit runs on across either edge, and a number isn't cut short at a
 * decimal or thousands separator ("146" inside "146.6" or "2,560").
 */
function onBoundaries(text: string, start: number, end: number): boolean {
  const first = charAt(text, start);
  const last = charBefore(text, end);
  const before = charBefore(text, start);
  const after = charAt(text, end);
  if (WORD_CHAR.test(first) && WORD_CHAR.test(before)) return false;
  if (WORD_CHAR.test(last) && WORD_CHAR.test(after)) return false;
  // A number continuing past either edge: "6" + ".6", or "2," + "560".
  if (DIGIT.test(last) && /^[.,]\p{Nd}/u.test(text.slice(end, end + 2))) return false;
  if (DIGIT.test(first) && /\p{Nd}[.,]$/u.test(text.slice(Math.max(0, start - 2), start)))
    return false;
  return true;
}

/**
 * Check a quote against a snapshot. Pass the snapshot's `normalizeWithMap` result
 * when verifying many quotes against one source.
 */
export function verifyQuote(quote: string, source: string | NormalizedText): Verification {
  const q = normalizePassage(quote);
  const normalizationVersion = NORMALIZATION_VERSION;
  if (q.length === 0) return { verified: false, reason: 'empty', normalizationVersion };
  if ([...q].length < MIN_QUOTE_LENGTH) {
    return { verified: false, reason: 'too_short', normalizationVersion };
  }
  const src = typeof source === 'string' ? normalizeWithMap(source) : source;

  let first = -1;
  let occurrences = 0;
  for (let i = src.text.indexOf(q); i !== -1; i = src.text.indexOf(q, i + 1)) {
    if (!onBoundaries(src.text, i, i + q.length)) continue;
    occurrences += 1;
    if (first === -1) first = i;
  }
  if (first === -1) return { verified: false, reason: 'not_found', normalizationVersion };
  return {
    verified: true,
    charStart: src.starts[first],
    charEnd: src.ends[first + q.length - 1],
    occurrences,
    normalizationVersion,
  };
}
