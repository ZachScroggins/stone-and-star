import { describe, expect, it } from 'vitest';

import {
  MIN_QUOTE_LENGTH,
  NORMALIZATION_VERSION,
  normalizePassage,
  normalizeWithMap,
  verifyQuote,
} from './verify';

// SYNTHETIC TEXT. Every passage here is invented to exercise the matcher; none of it
// describes a real monument, measurement or source.

const SOURCE = [
  'SYNTHETIC SOURCE. The Test Tower stood 146.6 metres tall when finished,',
  'according to the survey of 1999. Its base measured 2,560 feet on each side.',
  'The builders’ camp lay to the south — near the “old quarry” — and was',
  'abandoned later. Nobody recorded the date of the last shipment.',
  'A second tower was 14 metres tall.',
].join('\n');

/** The quote must come back out of the span it was found at. */
function expectSpan(quote: string, source = SOURCE) {
  const result = verifyQuote(quote, source);
  expect(result.verified).toBe(true);
  if (!result.verified) return result;
  expect(normalizePassage(source.slice(result.charStart, result.charEnd))).toBe(
    normalizePassage(quote)
  );
  return result;
}

describe('normalizeWithMap', () => {
  it('collapses whitespace and maps every unit back to the original', () => {
    const n = normalizeWithMap('  a \n\t b  ');
    expect(n.text).toBe('a b');
    expect(n.starts).toEqual([2, 3, 7]);
    expect(n.ends).toEqual([3, 7, 8]);
  });

  it('folds curly quotes, dashes and the minus sign', () => {
    expect(normalizePassage('‘a’ “b” c–d e—f g−h i‐j')).toBe(`'a' "b" c-d e-f g-h i-j`);
  });

  it('removes soft hyphens and zero-width characters', () => {
    expect(normalizePassage('pyra­mid​ ﻿base⁠line')).toBe('pyramid baseline');
  });

  it('applies NFKC per character with its combining marks', () => {
    // "e" + combining acute == precomposed "é"; the "ﬁ" ligature becomes "fi".
    expect(normalizePassage('café ﬁeld')).toBe('café field');
    const n = normalizeWithMap('xcafé');
    // The "é" maps back to both code units of "e" + U+0301.
    expect(n.text).toBe('xcafé');
    expect(n.starts[4]).toBe(4);
    expect(n.ends[4]).toBe(6);
  });

  it('keeps case and punctuation', () => {
    expect(normalizePassage('The Tower, 1999.')).toBe('The Tower, 1999.');
  });
});

describe('verifyQuote', () => {
  it('finds an exact quote and returns its original span', () => {
    const r = expectSpan('stood 146.6 metres tall when finished');
    expect(r).toMatchObject({ occurrences: 1, normalizationVersion: NORMALIZATION_VERSION });
  });

  it('accepts a quote split across a line break', () => {
    expectSpan('when finished, according to the survey of 1999');
  });

  it('accepts a quote across a non-breaking space', () => {
    expectSpan('abandoned later. Nobody recorded the date');
  });

  it('accepts straight quotes and dashes for curly quotes and em dashes', () => {
    expectSpan(`The builders' camp lay to the south - near the "old quarry" - and was`);
  });

  it('accepts curly quotes for straight ones in the source', () => {
    expectSpan('It said “two”, not three.', 'SYNTHETIC. It said "two", not three.');
  });

  it('accepts a soft hyphen in the source', () => {
    expectSpan('the great pyramid stood', 'SYNTHETIC: the great pyra­mid stood');
  });

  it('accepts extra whitespace in the quote', () => {
    expectSpan('  Its base   measured\n2,560 feet  ');
  });

  it('spans the whole original text, including collapsed whitespace', () => {
    const source = 'SYNTHETIC. alpha   beta gamma delta';
    const r = verifyQuote('alpha beta gamma', source);
    expect(r.verified && source.slice(r.charStart, r.charEnd)).toBe('alpha   beta gamma');
  });

  it('counts repeated passages', () => {
    const source = 'SYNTHETIC. the same sentence here. Later: the same sentence here.';
    const r = verifyQuote('the same sentence here', source);
    expect(r).toMatchObject({ verified: true, occurrences: 2, charStart: 11 });
  });

  it('reports spans in UTF-16 offsets after astral characters', () => {
    const source = '𓂀𓂀 SYNTHETIC glyph line, then the quoted words follow.';
    expectSpan('the quoted words follow', source);
  });

  it('accepts a normalized source passed in', () => {
    const n = normalizeWithMap(SOURCE);
    expect(verifyQuote('according to the survey of 1999', n).verified).toBe(true);
  });

  // ── Traps: each of these must fail ──────────────────────────────────────────

  it('rejects a changed number (near miss)', () => {
    expect(verifyQuote('stood 146.7 metres tall when finished', SOURCE)).toMatchObject({
      verified: false,
      reason: 'not_found',
    });
  });

  it('rejects a changed word (near miss)', () => {
    expect(verifyQuote('stood 146.6 meters tall when finished', SOURCE).verified).toBe(false);
  });

  it('rejects a dropped word', () => {
    expect(verifyQuote('stood 146.6 metres when finished', SOURCE).verified).toBe(false);
  });

  it('rejects a different case', () => {
    expect(verifyQuote('the test tower stood 146.6 metres', SOURCE).verified).toBe(false);
  });

  it('rejects a quote stitched from two places', () => {
    expect(
      verifyQuote('The Test Tower stood 146.6 metres tall and was abandoned later', SOURCE).verified
    ).toBe(false);
  });

  it('rejects a stitched quote joined with an ellipsis', () => {
    expect(
      verifyQuote('The Test Tower stood 146.6 metres tall … and was abandoned later', SOURCE)
        .verified
    ).toBe(false);
    expect(verifyQuote('The Test Tower stood ... tall when finished', SOURCE).verified).toBe(false);
  });

  it('rejects a number cut short at a decimal point', () => {
    // "stood 146" is in the source, but the source says 146.6.
    expect(verifyQuote('Test Tower stood 146', SOURCE).verified).toBe(false);
  });

  it('rejects a number cut short at a thousands separator', () => {
    expect(verifyQuote('Its base measured 2', SOURCE).verified).toBe(false);
  });

  it('rejects a number cut short inside its digits', () => {
    // "was 14" is a prefix of "was 146": the match would end inside a number.
    const source = 'SYNTHETIC. The wall was 146 metres long.';
    expect(verifyQuote('The wall was 14', source).verified).toBe(false);
    expect(verifyQuote('A second tower was 14 metres', SOURCE).verified).toBe(true);
  });

  it('rejects a match that starts or ends inside a word', () => {
    expect(verifyQuote('est Tower stood 146.6', SOURCE).verified).toBe(false);
    expect(verifyQuote('The Test Tower stoo', SOURCE).verified).toBe(false);
  });

  it('rejects a word broken by a visible hyphen at a line end', () => {
    const source = 'SYNTHETIC: the great pyra-\nmid stood on the plateau';
    expect(verifyQuote('the great pyramid stood', source).verified).toBe(false);
    expect(verifyQuote('the great pyra- mid stood', source).verified).toBe(true);
  });

  it('rejects a paraphrase', () => {
    expect(verifyQuote('The Test Tower was 146.6 metres high', SOURCE).verified).toBe(false);
  });

  it('rejects text that is not in the source at all', () => {
    expect(verifyQuote('The tower was built by giants in a single night', SOURCE)).toMatchObject({
      verified: false,
      reason: 'not_found',
    });
  });

  it('rejects empty and very short quotes', () => {
    expect(verifyQuote('  \n ', SOURCE)).toMatchObject({ verified: false, reason: 'empty' });
    expect(verifyQuote('146.6', SOURCE)).toMatchObject({ verified: false, reason: 'too_short' });
    expect('x'.repeat(MIN_QUOTE_LENGTH - 1).length).toBeLessThan(MIN_QUOTE_LENGTH);
  });

  it('does not turn superscripts, fractions or circled numbers into digits', () => {
    // NFKC would read "10²" as "102" and "3½" as "31⁄2", so a quote with a changed
    // number would verify. Those characters keep their own form (NFC only).
    const source = 'SYNTHETIC. The court covered 10² square units and the wall was 3½ units high.';
    expect(normalizePassage('10² and 3½ and ①')).toBe('10² and 3½ and ①');
    expect(verifyQuote('The court covered 102 square units', source).verified).toBe(false);
    expect(verifyQuote('the wall was 31/2 units high', source).verified).toBe(false);
    expect(verifyQuote('the wall was 31⁄2 units high', source).verified).toBe(false);
    // A number running into one of them is not a whole number either.
    expect(verifyQuote('The court covered 10', source).verified).toBe(false);
    expectSpan('The court covered 10² square units', source);
    // Fullwidth digits are decimal digits, so NFKC still folds them.
    expect(normalizePassage('ＮＯ．１２')).toBe('NO.12');
    expect(NORMALIZATION_VERSION).toBe(2);
  });

  it('rejects a quote longer than the source', () => {
    expect(verifyQuote(`${SOURCE} And more.`, SOURCE).verified).toBe(false);
  });
});
