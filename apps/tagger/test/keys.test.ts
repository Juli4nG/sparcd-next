import { describe, expect, it, vi } from 'vitest';
import type { Species } from '@sparcd/bucket';
import { signIn } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import {
  SHIFT, allKeys, keyName, keyOf, keyPressed, keysOf, letterKeys, loadKeys, parseKeys, shiftTap, updateKeys, withKey, withoutKeys, type SavedKeys,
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
const FILE = 'sparcd-next-ana/tagger-keys.json';
async function signedIn() {
  const s3 = fakeS3();
  vi.stubGlobal('fetch', s3.fetch);
  return { s3, session: await signIn(gate, 'ana', 'pw'), stored: () => JSON.parse(s3.text(FILE)) as SavedKeys };
}

describe('letterKeys', () => {
  const keys = letterKeys([bear, bobcat, badger, ghost, seven, slash, shift, none]);

  it('keys a species by its one-letter binding, lower-cased, so either case matches', () => {
    expect(keys.get('b')).toBe(bear);
    expect(keys.get('l')).toBe(bobcat);
    expect(keys.get('g')).toBe(ghost);
  });

  it('takes Shift, spelled so, and shows it so', () => {
    expect(keys.get(SHIFT)).toBe(shift);
    expect(keyOf(shift, keys)).toBe('Shift');
  });

  it('leaves out digits, /, longer bindings and none, and keeps the first species on a shared key', () => {
    expect([...keys.keys()].sort()).toEqual(['Shift', 'b', 'g', 'l']);
    expect([...letterKeys([sp('Lower', 'shift'), sp('Control', 'Control'), shift, sp('Second', 'Shift')])]).toEqual([[SHIFT, shift]]);
  });

  it('shows the key upper-case, only on the species that owns it', () => {
    expect(keyOf(bobcat, keys)).toBe('L');
    expect(keyOf(bear, keys)).toBe('B');
    expect(keyOf(badger, keys)).toBeNull();
    expect(keyOf(seven, keys)).toBeNull();
    expect(keyOf(none, keys)).toBeNull();
  });
});

describe("the lab's Shift under the person's own keys", () => {
  const list = [bear, { ...ghost, keyBinding: 'Shift' }];
  const [, lab] = list;

  it('is the lab species until the person puts another on it, or takes it off', () => {
    expect(allKeys(list, { numbers: [], letters: {} }).get(SHIFT)).toBe(lab);
    expect(allKeys(list, { numbers: [], letters: { Shift: 'Bear' } }).get(SHIFT)).toBe(bear);
    const off = withoutKeys({ numbers: [], letters: {} }, letterKeys(list), lab);
    expect(off.letters).toEqual({ Shift: null });
    expect(allKeys(list, off).has(SHIFT)).toBe(false);
    // Given back, it's the lab's again and isn't in the file.
    expect(withKey(off, letterKeys(list), lab, SHIFT)).toEqual({ numbers: [], letters: {} });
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

describe('the keys file', () => {
  it('reads only its own shape; anything else counts as no keys of their own', () => {
    const good = { numbers: ['Lynx rufus', null], letters: { x: 'Panthera onca', l: null, Shift: 'Canis latrans' } };
    expect(parseKeys(JSON.stringify(good))).toEqual(good);
    for (const bad of ['not json', 'null', '[]', '{"numbers":[]}', '{"numbers":"x","letters":{}}', '{"numbers":[1],"letters":{}}',
      '{"numbers":["a","a"],"letters":{}}', '{"numbers":[],"letters":{"X":"a"}}', '{"numbers":[],"letters":{"ab":"a"}}', '{"numbers":[],"letters":{"1":"a"}}', '{"numbers":[],"letters":{"x":5}}',
      '{"numbers":[],"letters":{"shift":"a"}}', '{"numbers":[],"letters":{"SHIFT":"a"}}'])
      expect(parseKeys(bad)).toBeNull();
  });

  it('a file from before keeps the number keys the person kept on those numbers, and its "for now" keys tag nothing', () => {
    // Written when free number keys showed the site's common species "for now": null was such a key.
    const old = parseKeys('{"numbers":["Bear",null,"Deer",null,null,null],"letters":{"x":"Bobcat"}}')!;
    const keys = allKeys([bear, bobcat, badger, none], old);
    expect([...keys].filter(([key]) => /\d/.test(key))).toEqual([['1', bear], ['3', none]]);
    expect(keys.get('x')).toBe(bobcat);
  });

  it('a malformed file counts as no keys of their own, and the next change replaces it', async () => {
    const { session, stored } = await signedIn();
    await session.bucket.putText('tagger-keys.json', '{"numbers": oops');
    const store = await loadKeys(session);
    expect(store.get().keys).toEqual({ numbers: [], letters: {} });
    await store.save((k) => withKey(k, new Map(), none, 'x'));
    expect(stored()).toEqual({ numbers: [], letters: { x: 'Deer' } });
    vi.unstubAllGlobals();
  });

  it('two tabs changing keys at once both land: each change goes onto the latest file', async () => {
    const { s3, session, stored } = await signedIn();
    const lab = letterKeys([bear, bobcat]);
    await updateKeys(session, (k) => withKey(k, lab, none, '1'));
    await Promise.all([
      updateKeys(session, (k) => withKey(k, lab, badger, 'x')),
      updateKeys(session, (k) => withKey(k, lab, bear, '2')),
      updateKeys(session, (k) => withoutKeys(k, lab, bobcat)),
    ]);
    expect(stored()).toEqual({ numbers: ['Deer', 'Bear'], letters: { x: 'Badger', b: null, l: null } });
    expect(s3.requests.filter((r) => r.method === 'PUT' && r.headers.get('if-match')).length).toBeGreaterThan(0);
    vi.unstubAllGlobals();
  });
});

describe('keyPressed', () => {
  const press = (key: string) => keyPressed({ key } as KeyboardEvent);

  it('reads a digit or one letter, lower-cased, and nothing else', () => {
    expect(['B', 'b', '7', '0', 'é', '𠀀'].map(press)).toEqual(['b', 'b', '7', '0', 'é', '𠀀']);
    for (const key of ['Enter', 'Escape', '/', ' ', 'Shift', 'ArrowLeft', '!']) expect(press(key)).toBeNull();
  });
});

describe('Shift', () => {
  /** Runs events through one tracker; each `up` that ends a press of Shift on its own counts as a tap. */
  const taps = (events: (['down' | 'up', string, Partial<KeyboardEvent>?] | ['cancel'])[]) => {
    const tap = shiftTap();
    let n = 0;
    for (const [kind, key, more] of events) {
      if (kind === 'cancel') tap.cancel();
      else if (kind === 'down') tap.down({ key, code: '', repeat: false, isComposing: false, ctrlKey: false, altKey: false, metaKey: false, shiftKey: key === 'Shift', ...more } as KeyboardEvent);
      else if (tap.up({ key, code: '', shiftKey: false, ...more } as KeyboardEvent)) n++;
    }
    return n;
  };

  it('taps once when let go with nothing else pressed, however long it was held', () => {
    expect(taps([['down', 'Shift'], ['up', 'Shift']])).toBe(1);
    expect(taps([['down', 'Shift'], ['down', 'Shift', { repeat: true }], ['down', 'Shift', { repeat: true }], ['up', 'Shift']])).toBe(1);
    expect(taps([['down', 'Shift'], ['up', 'Shift'], ['down', 'Shift'], ['up', 'Shift']])).toBe(2);
  });

  it('is only a modifier with another key, a click or a scroll while it was down', () => {
    expect(taps([['down', 'Shift'], ['down', 'L', { shiftKey: true }], ['up', 'L'], ['up', 'Shift']])).toBe(0);
    expect(taps([['down', 'Shift'], ['down', 'ArrowRight', { shiftKey: true }], ['up', 'Shift']])).toBe(0);
    expect(taps([['down', 'Shift'], ['down', 'Control', { shiftKey: true, ctrlKey: true }], ['up', 'Shift', { ctrlKey: true }]])).toBe(0);
    expect(taps([['down', 'Shift'], ['cancel'], ['up', 'Shift']])).toBe(0);
    // The next press on its own taps again.
    expect(taps([['down', 'Shift'], ['cancel'], ['up', 'Shift'], ['down', 'Shift'], ['up', 'Shift']])).toBe(1);
  });

  it('pressed with Ctrl, Alt or the Command key held, or with both Shifts, it never taps', () => {
    for (const held of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) expect(taps([['down', 'Shift', held], ['up', 'Shift', held]])).toBe(0);
    // Left down, right down, left up with right still held, right up.
    const left = { code: 'ShiftLeft' };
    const right = { code: 'ShiftRight' };
    expect(taps([['down', 'Shift', left], ['down', 'Shift', right], ['up', 'Shift', { ...left, shiftKey: true }], ['up', 'Shift', right]])).toBe(0);
    expect(taps([['down', 'Shift', left], ['down', 'Shift', right], ['up', 'Shift', left], ['up', 'Shift', right]])).toBe(0);
  });

  it('pressed while another key is held, as → held before it repeats, it never taps, even if that key is let go first', () => {
    const arrow = { code: 'ArrowRight' };
    expect(taps([['down', 'ArrowRight', arrow], ['down', 'Shift'], ['up', 'Shift']])).toBe(0);
    expect(taps([['down', 'a', { code: 'KeyA' }], ['down', 'Shift'], ['up', 'a', { code: 'KeyA', shiftKey: true }], ['up', 'Shift']])).toBe(0);
    // Once that key is let go first, Shift taps again.
    expect(taps([['down', 'ArrowRight', arrow], ['up', 'ArrowRight', arrow], ['down', 'Shift'], ['up', 'Shift']])).toBe(1);
  });

  it('a key whose release never came holds Shift back only until the Command key is let go or the window loses focus', () => {
    // macOS sends no release for C after Command+C.
    expect(taps([['down', 'Meta'], ['down', 'c', { code: 'KeyC', metaKey: true }], ['up', 'Meta'], ['down', 'Shift'], ['up', 'Shift']])).toBe(1);
    const tap = shiftTap();
    tap.down({ key: 'a', code: 'KeyA' } as KeyboardEvent);
    tap.blur();
    tap.down({ key: 'Shift', code: 'ShiftLeft' } as KeyboardEvent);
    expect(tap.up({ key: 'Shift', code: 'ShiftLeft', shiftKey: false } as KeyboardEvent)).toBe(true);
  });

  it('typing into an input method, Shift is the input method\'s', () => {
    expect(taps([['down', 'Shift', { isComposing: true }], ['up', 'Shift']])).toBe(0);
    expect(taps([['down', 'Shift'], ['down', 'Process', { code: 'KeyK' }], ['up', 'Shift']])).toBe(0);
    // A key the input method took, let go once it's done, holds nothing back.
    expect(taps([['down', 'Process', { code: 'KeyK', isComposing: true }], ['up', 'k', { code: 'KeyK' }], ['down', 'Shift'], ['up', 'Shift']])).toBe(1);
  });

  it('is a key a species can have, saved and shown as Shift, and one species keeps one key', () => {
    const list = [bear, bobcat, none];
    const lab = letterKeys(list);
    const own = withKey({ numbers: [], letters: {} }, lab, bobcat, SHIFT);
    expect(own).toEqual({ numbers: [], letters: { l: null, Shift: 'Bobcat' } });
    expect(parseKeys(JSON.stringify(own))).toEqual(own);
    const keys = allKeys(list, own);
    expect(keys.get(SHIFT)).toBe(bobcat);
    expect(keyOf(bobcat, keys)).toBe('Shift');
    expect(keyName('shift')).toBe('SHIFT');
    const moved = withKey(own, lab, none, SHIFT);
    expect(allKeys(list, moved).get(SHIFT)).toBe(none);
    expect(keyOf(bobcat, allKeys(list, moved))).toBeNull();
    expect(withoutKeys(moved, lab, none).letters).toEqual({ l: null });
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

describe('saving keys', () => {
  const lab = letterKeys([bear]);

  it('a key set from a stale tab goes onto the keys as saved', async () => {
    const { session, stored } = await signedIn();
    // This tab saw Badger on 1; another window has since moved Badger to 2 and put Deer on 1.
    await session.bucket.putText('tagger-keys.json', JSON.stringify({ numbers: ['Deer', 'Badger'], letters: {} }));
    await updateKeys(session, (k) => withKey(k, lab, bear, '1'));
    expect(stored().numbers).toEqual(['Bear', 'Badger']);
    vi.unstubAllGlobals();
  });

  it('an edit shows at once; one that failed goes again with the next one, and both land', async () => {
    const { s3, session, stored } = await signedIn();
    const store = await loadKeys(session);
    s3.failures.push(403);
    const saving = store.save((k) => withKey(k, lab, badger, 'x'));
    expect(store.get().keys.letters).toEqual({ x: 'Badger' });
    await saving;
    expect(store.get()).toEqual({ keys: { numbers: [], letters: { x: 'Badger' } }, problem: 'failed' });
    await store.save((k) => withKey(k, lab, none, '3'));
    const both = { numbers: [null, null, 'Deer'], letters: { x: 'Badger' } };
    expect(store.get()).toEqual({ keys: both, problem: null });
    expect(stored()).toEqual(both);
    vi.unstubAllGlobals();
  });

  it("an edit that can't make a valid file writes nothing and says the keys changed", async () => {
    const { session, stored } = await signedIn();
    const store = await loadKeys(session);
    await store.save((k) => ({ ...k, numbers: ['Bear', 'Bear'] }));
    expect(store.get()).toEqual({ keys: { numbers: [], letters: {} }, problem: 'changed' });
    expect(stored()).toEqual({ numbers: [], letters: {} });
    vi.unstubAllGlobals();
  });
});
