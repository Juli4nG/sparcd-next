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

describe('letterKeys with the person\'s own', () => {
  const keys = letterKeys([bear, bobcat, badger, ghost, none], { x: 'Deer', b: 'Badger', l: null, q: 'gone from the list' });

  it('puts their species on a letter, over the lab\'s, and null turns a lab letter off', () => {
    expect(keys.get('x')).toBe(none);
    expect(keys.get('b')).toBe(badger);
    expect(keys.has('l')).toBe(false);
    expect(keys.has('q')).toBe(false);
    expect(keys.get('g')).toBe(ghost);
  });

  it('shows the first letter that tags a species', () => {
    expect(letterOf(none, keys)).toBe('X');
    expect(letterOf(badger, keys)).toBe('B');
    expect(letterOf(bear, keys)).toBeNull();
    expect(letterOf(badger, letterKeys([badger], { z: 'Badger', c: 'Badger' }))).toBe('B');
  });
});
