import { describe, expect, it, vi } from 'vitest';
import type { Species } from '@sparcd/bucket';
import { signIn } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { numberKeys, shownKeys, withNumber } from '../src/tag/favorites';
import { fromStart, keysSaver, letterKeys, loadKeys, letterOf, parseKeys, pinKeys, readKeys, updateKeys, withLetter, type SavedKeys } from '../src/tag/keys';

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

describe('keys.json', () => {
  it('reads only its own shape; anything else counts as no keys of their own', () => {
    const good = { numbers: ['Lynx rufus', null], letters: { x: 'Panthera onca', l: null } };
    expect(parseKeys(JSON.stringify(good))).toEqual(good);
    for (const bad of ['not json', 'null', '[]', '{"numbers":[]}', '{"numbers":"x","letters":{}}', '{"numbers":[1],"letters":{}}',
      '{"numbers":["a","a"],"letters":{}}', '{"numbers":[],"letters":{"X":"a"}}', '{"numbers":[],"letters":{"ab":"a"}}', '{"numbers":[],"letters":{"x":5}}'])
      expect(parseKeys(bad)).toBeNull();
  });

  it('a malformed file reads as none, and the next change replaces it', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const { bucket } = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
    await bucket.putText('keys.json', '{"numbers": oops');
    expect(await readKeys(bucket)).toBeNull();
    await updateKeys(bucket, (k) => withLetter(k, 'x', 'Panthera onca'));
    expect(await readKeys(bucket)).toEqual({ numbers: [], letters: { x: 'Panthera onca' } });
    vi.unstubAllGlobals();
  });

  it('two tabs changing keys at once both land: each change goes onto the latest file', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const { bucket } = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
    await updateKeys(bucket, (k) => pinKeys(k, ['Lynx rufus'], new Set()));
    await Promise.all([
      updateKeys(bucket, (k) => withLetter(k, 'x', 'Panthera onca')),
      updateKeys(bucket, (k) => pinKeys(k, [null, 'Ursus americanus'], new Set())),
      updateKeys(bucket, (k) => withLetter(k, 'l', null)),
    ]);
    expect(await readKeys(bucket)).toEqual({ numbers: ['Lynx rufus', 'Ursus americanus'], letters: { x: 'Panthera onca', l: null } });
    expect(s3.requests.filter((r) => r.method === 'PUT' && r.headers.get('if-match')).length).toBeGreaterThan(0);
    vi.unstubAllGlobals();
  });
});

describe('pinKeys', () => {
  it('fills free keys and keys whose species left the list, never a kept one, and never puts a species on two keys', () => {
    const keys = { numbers: ['Lynx rufus', 'gone', null], letters: {} };
    expect(pinKeys(keys, ['Canis latrans', 'Canis latrans', 'Lynx rufus'], new Set(['Lynx rufus', 'Canis latrans'])).numbers).toEqual(['Lynx rufus', 'Canis latrans', null]);
  });
});

describe('saving keys from a tab that is behind', () => {
  const gate = { gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' };
  const list = [bear, badger, none];
  const putOn = (i: number, key: string) => (k: SavedKeys) => ({ ...k, numbers: withNumber(k.numbers, shownKeys(list, new Map(), 3, k.numbers), 3, i, key) });

  it('a swap works out from the keys as saved, not as the stale tab showed them', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const { bucket } = await signIn(gate, 'ana', 'pw');
    // This tab saw Badger on 1 and Bear on 2; another window has since put Bear on 1 and Badger on 2.
    await bucket.putText('keys.json', JSON.stringify({ numbers: ['Bear', 'Badger', null], letters: {} }));
    await updateKeys(bucket, putOn(1, 'Bear'));
    expect((await readKeys(bucket))!.numbers).toEqual(['Badger', 'Bear', null]);
    vi.unstubAllGlobals();
  });

  it('a save that failed goes again with the next one, and both land', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const { bucket } = await signIn(gate, 'ana', 'pw');
    const done = vi.fn();
    const save = keysSaver(bucket, done);
    s3.failures.push(403);
    await save((k) => withLetter(k, 'x', 'Bear'));
    expect(done).toHaveBeenLastCalledWith(null, 'failed');
    await save(putOn(0, 'Deer'));
    const both = { numbers: ['Deer', null, 'Bear'], letters: { x: 'Bear' } };
    expect(done).toHaveBeenLastCalledWith(both, null);
    expect(await readKeys(bucket)).toEqual(both);
    vi.unstubAllGlobals();
  });

  it("an edit that can't make a valid layout writes nothing and says the keys changed", async () => {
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

describe('keys carried over from this computer', () => {
  it('a helper with old keys here, no tags of their own and no keys file keeps those keys on the first save', async () => {
    const s3 = fakeS3();
    vi.stubGlobal('fetch', s3.fetch);
    const old = new Map([['sparcd-tagger-number-keys.ana.owl-canyon', JSON.stringify(['Deer', null, 'Badger'])]]);
    vi.stubGlobal('localStorage', { length: old.size, key: (i: number) => [...old.keys()][i] ?? null, getItem: (k: string) => old.get(k) ?? null });
    const session = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
    const loaded = await loadKeys(session);
    expect(loaded).toEqual({ saved: null, start: ['Deer', null, 'Badger'] });
    const list = [bear, badger, none];
    // What the Tagger saves first: its free keys, pinned, worked out from the keys as saved.
    await updateKeys(session.bucket, fromStart(loaded.start, (k) => pinKeys(k, numberKeys(list, new Map(), 3, k.numbers).kept, new Set(['Bear', 'Badger', 'Deer']))));
    expect((await readKeys(session.bucket))!.numbers).toEqual(['Deer', null, 'Badger']);
    vi.unstubAllGlobals();
  });
});
