import { describe, expect, it } from 'vitest';

import { isAdminId, parseAdminIds } from './admin';

describe('parseAdminIds', () => {
  it('splits, trims and drops blanks', () => {
    expect([...parseAdminIds(' a1 , b2,,  ,c3 ')]).toEqual(['a1', 'b2', 'c3']);
  });

  it('is empty when unset or blank', () => {
    expect(parseAdminIds(undefined).size).toBe(0);
    expect(parseAdminIds('').size).toBe(0);
    expect(parseAdminIds(' , ').size).toBe(0);
  });
});

describe('isAdminId', () => {
  it('admits only listed ids', () => {
    expect(isAdminId('a1', 'a1,b2')).toBe(true);
    expect(isAdminId('b2', 'a1, b2')).toBe(true);
    expect(isAdminId('c3', 'a1,b2')).toBe(false);
  });

  it('admits nobody when the list is empty or the user is missing', () => {
    expect(isAdminId('a1', undefined)).toBe(false);
    expect(isAdminId('a1', '')).toBe(false);
    expect(isAdminId(null, 'a1')).toBe(false);
    expect(isAdminId('', ',')).toBe(false);
  });

  it('does not match partial ids', () => {
    expect(isAdminId('a', 'a1')).toBe(false);
    expect(isAdminId('a1,b2', 'a1,b2')).toBe(false);
  });
});
