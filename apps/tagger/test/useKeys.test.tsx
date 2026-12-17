// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { signIn, type Session, type Species } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { loadKeys, type SavedKeys } from '../src/tag/keys';
import { useKeys } from '../src/tag/useKeys';

const sp = (name: string, keyBinding: string | null): Species => ({ name, scientificName: name, speciesIconURL: '', keyBinding, observationType: 'animal' });
const bear = sp('Bear', 'B');
const badger = sp('Badger', null);
const deer = sp('Deer', null);
const species = [bear, badger, deer];
const FILE = 'sparcd-next-ana/tagger-keys.json';

let s3: ReturnType<typeof fakeS3>;
let session: Session;
beforeEach(async () => {
  s3 = fakeS3();
  vi.stubGlobal('fetch', s3.fetch);
  session = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
  // Number keys this computer kept before they were saved with the person's uploads.
  localStorage.setItem('sparcd-tagger-number-keys.ana.owl-canyon', JSON.stringify(['Deer', null, 'Badger']));
});
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

// Straight into storage: in jsdom, bucket.putText's bytes come from another realm's TextEncoder.
const put = (key: string, keys: SavedKeys) => void s3.objects.set(`sparcd-next-ana/${key}`, { body: Buffer.from(JSON.stringify(keys)), contentType: 'application/json' });
const stored = () => JSON.parse(s3.text(FILE)) as SavedKeys;
const writes = () => s3.requests.filter((r) => r.method === 'PUT' && r.url.pathname.endsWith('/tagger-keys.json'));
async function mount() {
  const loaded = await loadKeys(session);
  return renderHook(() => useKeys(species, loaded));
}
const shown = (keys: Map<string, Species>) => Object.fromEntries([...keys].map(([key, s]) => [key, s.name]));

it("starts tagger-keys.json once, from keys.json's letters and this computer's number keys when keys.json has none", async () => {
  put('keys.json', { numbers: [], letters: { x: 'Badger' } });
  const { result } = await mount();
  expect(shown(result.current.all)).toEqual({ b: 'Bear', x: 'Badger', 1: 'Deer', 3: 'Badger' });
  expect(stored()).toEqual({ numbers: ['Deer', null, 'Badger'], letters: { x: 'Badger' } });
  expect(writes().map((r) => r.headers.get('if-none-match'))).toEqual(['*']);
});

it('number keys kept in keys.json start it over this computer\'s, and its "for now" keys tag nothing', async () => {
  put('keys.json', { numbers: ['Bear', null, null, null, null, null], letters: {} });
  const { result } = await mount();
  expect(shown(result.current.all)).toEqual({ b: 'Bear', 1: 'Bear' });
});

it("once tagger-keys.json is there it's what counts: nothing is written, and keys.json from an old tab is ignored", async () => {
  put('tagger-keys.json', { numbers: [null, 'Bear'], letters: {} });
  put('keys.json', { numbers: ['Badger', 'Deer'], letters: { x: 'Deer' } });
  const { result } = await mount();
  expect(shown(result.current.all)).toEqual({ b: 'Bear', 2: 'Bear' });
  // An old tab, still open, moves its number keys again.
  put('keys.json', { numbers: ['Deer', 'Badger', 'Bear'], letters: {} });
  const again = await mount();
  expect(shown(again.result.current.all)).toEqual({ b: 'Bear', 2: 'Bear' });
  expect(writes()).toHaveLength(0);
});

it('a tab that starts tagger-keys.json first wins over this one', async () => {
  let raced = false;
  vi.stubGlobal('fetch', async (req: Request) => {
    if (req.method === 'PUT' && req.url.endsWith('/tagger-keys.json') && !raced) {
      raced = true;
      put('tagger-keys.json', { numbers: [], letters: { x: 'Deer' } });
    }
    return s3.fetch(req);
  });
  const { result } = await mount();
  expect(shown(result.current.all)).toEqual({ b: 'Bear', x: 'Deer' });
  expect(stored()).toEqual({ numbers: [], letters: { x: 'Deer' } });
  expect(writes()).toHaveLength(1);
});

it("a file another tab starts while this one reads the old keys is what shows, and this tab doesn't write it again", async () => {
  put('keys.json', { numbers: [], letters: { x: 'Badger' } });
  vi.stubGlobal('fetch', async (req: Request) => {
    if (req.method === 'GET' && req.url.endsWith('/keys.json') && !req.url.endsWith('/tagger-keys.json')) {
      put('tagger-keys.json', { numbers: [], letters: { x: 'Deer' } });
    }
    if (req.method === 'PUT' && req.headers.get('if-match')) return new Response('fail', { status: 403 });
    return s3.fetch(req);
  });
  const { result } = await mount();
  expect(shown(result.current.all)).toEqual({ b: 'Bear', x: 'Deer' });
  expect(writes().map((r) => r.headers.get('if-none-match'))).toEqual(['*']);
});

it('a first read that fails leaves the old keys to the first change, which starts the file from them', async () => {
  put('keys.json', { numbers: [], letters: { x: 'Badger' } });
  s3.failures.push(403);
  const { result } = await mount();
  expect(shown(result.current.all)).toEqual({ b: 'Bear' });
  expect(writes()).toHaveLength(0);
  act(() => result.current.set(deer, '2'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  await waitFor(() => expect(shown(result.current.all)).toEqual({ b: 'Bear', x: 'Badger', 2: 'Deer', 3: 'Badger' }));
  expect(stored()).toEqual({ numbers: [null, 'Deer', 'Badger'], letters: { x: 'Badger' } });
  expect(writes()[0].headers.get('if-none-match')).toBe('*');
});

it('old keys read to start the file still show when writing it fails, and the first change writes it', async () => {
  put('keys.json', { numbers: [], letters: { x: 'Badger' } });
  let failed = false;
  vi.stubGlobal('fetch', async (req: Request) => {
    if (req.method === 'PUT' && req.url.endsWith('/tagger-keys.json') && !failed) {
      failed = true;
      return new Response('fail', { status: 403 });
    }
    return s3.fetch(req);
  });
  const { result } = await mount();
  expect(failed).toBe(true);
  expect(shown(result.current.all)).toEqual({ b: 'Bear', x: 'Badger', 1: 'Deer', 3: 'Badger' });
  expect(s3.objects.has(FILE)).toBe(false);
  act(() => result.current.set(deer, '2'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  await waitFor(() => expect(result.current.problem).toBeNull());
  expect(stored()).toEqual({ numbers: [null, 'Deer', 'Badger'], letters: { x: 'Badger' } });
  expect(writes()[0].headers.get('if-none-match')).toBe('*');
});

it('two uploads opening at once share one set of keys', async () => {
  const [a, b] = await Promise.all([loadKeys(session), loadKeys(session)]);
  expect(a).toBe(b);
  expect(stored()).toEqual({ numbers: ['Deer', null, 'Badger'], letters: {} });
});

it('a change that failed to save still shows on the next upload, and goes again with the next change there', async () => {
  const first = await mount();
  s3.failures.push(403);
  act(() => first.result.current.set(bear, '4'));
  await waitFor(() => expect(first.result.current.problem).toBe('failed'));
  first.unmount();

  const next = await mount();
  expect(next.result.current.all.get('4')).toBe(bear);
  expect(next.result.current.problem).toBe('failed');
  act(() => next.result.current.set(badger, 'x'));
  await waitFor(() => expect(next.result.current.problem).toBeNull());
  expect(stored()).toEqual({ numbers: ['Deer', null, null, 'Bear'], letters: { b: null, x: 'Badger' } });
});
