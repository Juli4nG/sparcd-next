import { describe, expect, it } from 'vitest';
import type { Species } from '@sparcd/bucket';
import { letterKeys, letterOf } from '../src/tag/keys';

const sp = (name: string, keyBinding: string | null, observationType: Species['observationType'] = 'animal'): Species => ({
  name, scientificName: name, speciesIconURL: '', keyBinding, observationType,
});
const bear = sp('Bear', 'B');
const bobcat = sp('Bobcat', 'l');
const badger = sp('Badger', 'b');
const ghost = sp('Ghost', 'G', 'blank');
const seven = sp('Seven', '7');
const slash = sp('Slash', '/');
const shift = sp('Shifty', 'Shift');
const none = sp('Deer', null);

describe('letterKeys', () => {
  const keys = letterKeys([bear, bobcat, badger, ghost, seven, slash, shift, none]);

  it('keys a species by its one-letter binding, lower-cased, so either case matches', () => {
    expect(keys.get('b')).toBe(bear);
    expect(keys.get('l')).toBe(bobcat);
    expect(keys.get('g')).toBe(ghost);
  });

  it('leaves out digits, /, longer bindings and none, and keeps the first species on a shared letter', () => {
    expect([...keys.keys()].sort()).toEqual(['b', 'g', 'l']);
  });

  it('shows the key upper-case, only on the species that owns it', () => {
    expect(letterOf(bobcat, keys)).toBe('L');
    expect(letterOf(bear, keys)).toBe('B');
    expect(letterOf(badger, keys)).toBeNull();
    expect(letterOf(seven, keys)).toBeNull();
    expect(letterOf(none, keys)).toBeNull();
  });
});
