import { describe, expect, it } from 'vitest';
import { isNoLocation, normalizeLocationId } from '../src/data';

describe('location ID rules', () => {
  it('treats 0000 and empty as no location', () => {
    expect(isNoLocation('0000')).toBe(true);
    expect(isNoLocation('')).toBe(true);
    expect(isNoLocation('  ')).toBe(true);
    expect(isNoLocation('0001')).toBe(false);
  });

  it('normalizes IDs that differ only in case or punctuation', () => {
    expect(normalizeLocationId('SR-07')).toBe('SR07');
    expect(normalizeLocationId('sr 07')).toBe('SR07');
    expect(normalizeLocationId('SR07')).toBe('SR07');
  });
});
