import { describe, expect, it, vi } from 'vitest';
import type { Species } from '@sparcd/bucket';
import { signIn } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import {
  allKeys, fromStart, keyOf, keysOf, keysSaver, letterKeys, loadKeys, parseKeys, readKeys, updateKeys, withKey, withoutKeys, type SavedKeys,
} from '../src/tag/keys';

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
const gate = { gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' };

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
    expect(keyOf(bobcat, keys)).toBe('L');
    expect(keyOf(bear, keys)).toBe('B');
    expect(keyOf(badger, keys)).toBeNull();
    expect(keyOf(seven, keys)).toBeNull();
    expect(keyOf(none, keys)).toBeNull();
  });
});

describe("the person's own keys", () => {
  const list = [bear, bobcat, badger, ghost, none];
  const keys = allKeys(list, { numbers: ['Badger', null, 'gone from the list', 'Deer'], letters: { x: 'Deer', b: 'Badger', l: null, q: 'gone from the list' } });

  it('puts their species on a letter over the lab\'s, null turns a lab letter off, and numbers are keys like letters', () => {
    expect(keys.get('x')).toBe(none);
    expect(keys.get('b')).toBe(badger);
    expect(keys.get('1')).toBe(badger);
    expect(keys.get('4')).toBe(none);
    expect(keys.get('g')).toBe(ghost);
    for (const key of ['l', 'q', '2', '3', '0']) expect(keys.has(key)).toBe(false);
  });

  it('shows a number before a letter, and lists every key a species has', () => {
    expect(keyOf(badger, keys)).toBe('1');
    expect(keysOf(none, keys)).toEqual(['4', 'X']);
    expect(keyOf(bear, keys)).toBeNull();
  });
});

describe('keys.json', () => {
  it('reads only its own shape; anything else counts as no keys of their own', () => {
    const good = { numbers: ['Lynx rufus', null], letters: { x: 'Panthera onca', l: null } };
    expect(parseKeys(JSON.stringify(good))).toEqual(good);
    for (const bad of ['not json', 'null', '[]', '{"numbers":[]}', '{"numbers":"x","letters":{}}', '{"numbers":[1],"letters":{}}',
      '{"numbers":["a","a"],"letters":{}}', '{"numbers":[],"letters":{"X":"a"}}', '{"numbers":[],"letters":{"ab":"a"}}', '{"numbers":[],"letters":{"1":"a"}}', '{"numbers":[],"letters":{"x":5}}'])
      expect(parseKeys(bad)).toBeNull();
  });

  it('a file from before keeps the number keys the person kept on those numbers, and its "for now" keys tag nothing', () => {
    // Written when free number keys showed the site's common species "for now": null was such a key.
    const old = parseKeys('{"numbers":["Bear",null,"Deer",null,null,null],"letters":{"x":"Bobcat"}}')!;
    const keys = allKeys([bear, bobcat, badger, none], old);
    expect([...keys].filter(([key]) => /\d/.test(key))).toEqual([['1', bear], ['3', none]]);
    expect(keys.get('x')).toBe(bobcat);
  });

  it('a malformed file reads as none, and the next change replaces it', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const { bucket } = await signIn(gate, 'ana', 'pw');
    await bucket.putText('keys.json', '{"numbers": oops');
    expect(await readKeys(bucket)).toBeNull();
    await updateKeys(bucket, (k) => withKey(k, new Map(), none, 'x'));
    expect(await readKeys(bucket)).toEqual({ numbers: [], letters: { x: 'Deer' } });
    vi.unstubAllGlobals();
  });

  it('two tabs changing keys at once both land: each change goes onto the latest file', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const { bucket } = await signIn(gate, 'ana', 'pw');
    const lab = letterKeys([bear, bobcat]);
    await updateKeys(bucket, (k) => withKey(k, lab, none, '1'));
    await Promise.all([
      updateKeys(bucket, (k) => withKey(k, lab, badger, 'x')),
      updateKeys(bucket, (k) => withKey(k, lab, bear, '2')),
      updateKeys(bucket, (k) => withoutKeys(k, lab, bobcat)),
    ]);
    expect(await readKeys(bucket)).toEqual({ numbers: ['Deer', 'Bear'], letters: { x: 'Badger', b: null, l: null } });
    expect(s3.requests.filter((r) => r.method === 'PUT' && r.headers.get('if-match')).length).toBeGreaterThan(0);
    vi.unstubAllGlobals();
  });
});

describe('setting a key from the species', () => {
  const list = [bear, bobcat, badger, ghost, none];
  const lab = letterKeys(list);
  const start: SavedKeys = { numbers: ['Badger', null, 'Deer'], letters: { x: 'Deer' } };
  const after = (edit: (k: SavedKeys) => SavedKeys) => {
    const own = edit(start);
    expect(parseKeys(JSON.stringify(own))).toEqual(own);
    return allKeys(list, own);
  };

  it('a free number becomes the species\' key, and it leaves every other key it had, the lab\'s letter included', () => {
    const keys = after((k) => withKey(k, lab, bear, '5'));
    expect(keysOf(bear, keys)).toEqual(['5']);
    expect(keys.has('b')).toBe(false);
    expect(keysOf(badger, keys)).toEqual(['1']);
  });

  it('a key another species had moves to this one, and that species is left without it', () => {
    const keys = after((k) => withKey(k, lab, bobcat, '1'));
    expect(keys.get('1')).toBe(bobcat);
    expect(keysOf(badger, keys)).toEqual([]);
    expect(keysOf(bobcat, keys)).toEqual(['1']);

    const taken = after((k) => withKey(k, lab, none, 'l'));
    expect(keysOf(none, taken)).toEqual(['L']);
    expect(keysOf(bobcat, taken)).toEqual([]);
  });

  it('a species moved to another key frees the one it had', () => {
    const keys = after((k) => withKey(k, lab, none, '9'));
    expect(keysOf(none, keys)).toEqual(['9']);
    expect(keys.has('3')).toBe(false);
    expect(keys.has('x')).toBe(false);
  });

  it('removing takes every key off a species, and the lab\'s letter for it is off too', () => {
    const own = withoutKeys(withoutKeys(start, lab, none), lab, bobcat);
    expect(own).toEqual({ numbers: ['Badger', null, null], letters: { l: null } });
    expect(keysOf(bobcat, allKeys(list, own))).toEqual([]);
  });

  it('the lab\'s letter given back to its species is the lab\'s again, whoever had it', () => {
    const own = withKey(withKey(withoutKeys(start, lab, bobcat), lab, none, 'l'), lab, bobcat, 'l');
    expect(own.letters).toEqual({});
    const keys = allKeys(list, own);
    expect(keysOf(bobcat, keys)).toEqual(['L']);
    expect(keysOf(none, keys)).toEqual([]);
  });

  it('the blank entry can take a letter, which leaves 0 as it is', () => {
    const keys = after((k) => withKey(k, lab, ghost, 'h'));
    expect(keysOf(ghost, keys)).toEqual(['H']);
    expect(keys.has('g')).toBe(false);
  });
});

describe('saving keys from a tab that is behind', () => {
  const lab = letterKeys([bear]);

  it('a key set from a stale tab goes onto the keys as saved', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const { bucket } = await signIn(gate, 'ana', 'pw');
    // This tab saw Badger on 1; another window has since moved Badger to 2 and put Deer on 1.
    await bucket.putText('keys.json', JSON.stringify({ numbers: ['Deer', 'Badger'], letters: {} }));
    await updateKeys(bucket, (k) => withKey(k, lab, bear, '1'));
    expect((await readKeys(bucket))!.numbers).toEqual(['Bear', 'Badger']);
    vi.unstubAllGlobals();
  });

  it('a save that failed goes again with the next one, and both land', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const { bucket } = await signIn(gate, 'ana', 'pw');
    const done = vi.fn();
    const save = keysSaver(bucket, done);
    s3.failures.push(403);
    await save((k) => withKey(k, lab, badger, 'x'));
    expect(done).toHaveBeenLastCalledWith(null, 'failed');
    await save((k) => withKey(k, lab, none, '3'));
    const both = { numbers: [null, null, 'Deer'], letters: { x: 'Badger' } };
    expect(done).toHaveBeenLastCalledWith(both, null);
    expect(await readKeys(bucket)).toEqual(both);
    vi.unstubAllGlobals();
  });

  it("an edit that can't make a valid file writes nothing and says the keys changed", async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const { bucket } = await signIn(gate, 'ana', 'pw');
    const done = vi.fn();
    await keysSaver(bucket, done)((k) => ({ ...k, numbers: ['Bear', 'Bear'] }));
    expect(done).toHaveBeenLastCalledWith({ numbers: [], letters: {} }, 'changed');
    expect(await readKeys(bucket)).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe('number keys kept only on this computer', () => {
  it('carry over into the file with no keys yet, as the person\'s own', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const old = new Map([['sparcd-tagger-number-keys.ana.owl-canyon', JSON.stringify(['Deer', null, 'Badger'])]]);
    vi.stubGlobal('localStorage', { length: old.size, key: (i: number) => [...old.keys()][i] ?? null, getItem: (k: string) => old.get(k) ?? null });
    const session = await signIn(gate, 'ana', 'pw');
    const loaded = await loadKeys(session);
    expect(loaded).toEqual({ saved: null, start: ['Deer', null, 'Badger'] });
    // What the Tagger saves as it opens.
    await updateKeys(session.bucket, fromStart(loaded.start, (k) => k));
    expect(await readKeys(session.bucket)).toEqual({ numbers: ['Deer', null, 'Badger'], letters: {} });
    // Once the file has number keys, it's what counts.
    await updateKeys(session.bucket, fromStart(loaded.start, (k) => withKey(k, new Map(), bear, '2')));
    expect((await readKeys(session.bucket))!.numbers).toEqual(['Deer', 'Bear', 'Badger']);
    vi.unstubAllGlobals();
  });
});
