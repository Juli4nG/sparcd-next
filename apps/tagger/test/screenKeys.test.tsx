// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { signIn, type Deployment, type Media, type Species } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import type { Card } from '../src/data/card';
import { speciesTag, type PhotoTag } from '../src/data/tags';
import type { Tagging } from '../src/data/useTagging';
import { loadKeys, type LoadedKeys, type SavedKeys } from '../src/tag/keys';
import { SimpleTag } from '../src/tag/Simple';

const sp = (name: string, scientificName: string, keyBinding: string | null, observationType: Species['observationType'] = 'animal'): Species => ({
  name, scientificName, speciesIconURL: '', keyBinding, observationType,
});
const species = [
  sp('Bobcat', 'Lynx rufus', 'L'),
  sp('Black bear', 'Ursus americanus', 'B'),
  sp('Mule deer', 'Odocoileus hemionus', null),
  sp('Gray fox', 'Urocyon cinereoargenteus', null),
  sp('Ghost', '', 'G', 'blank'),
];
const photo = (n: number): Media => ({ mediaID: `m${n}`, deploymentID: 'owl_1', timestamp: `2026-11-0${n}T10:00:00Z`, filePath: `Media/m${n}/x.jpg`, fileMediatype: 'image/jpeg' }) as Media;
const card: Card = {
  deployment: { deploymentID: 'owl_1', locationID: 'owl' } as Deployment,
  photos: [photo(1), photo(2)],
  tags: new Map(),
  own: true,
  imageUrl: () => Promise.resolve('blob:photo'),
  observations: [],
};

function Screen({ loaded, status = 'idle', list = species, start }: { loaded: LoadedKeys; status?: Tagging['status']; list?: Species[]; start?: Map<string, PhotoTag[]> }) {
  const [tags, setTags] = useState(start ?? new Map<string, PhotoTag[]>());
  const tagging = {
    tags,
    edit: (ids: string[], change: (tags: PhotoTag[], id: string) => PhotoTag[]) => {
      const next = new Map(tags);
      for (const id of ids) next.set(id, change(next.get(id) ?? [], id));
      setTags(next);
      return next;
    },
    undo: () => {},
    canUndo: false,
    status,
    saveNow: () => {},
  } as Tagging;
  return <SimpleTag species={list} card={card} title="Owl" phoneTitle="Owl" tagging={tagging} back="#" savedKeys={loaded} />;
}

let session: Awaited<ReturnType<typeof signIn>>;
/** The person's keys, as their tagger-keys.json holds them. */
async function keys(file: SavedKeys) {
  const s3 = fakeS3();
  vi.stubGlobal('fetch', s3.fetch);
  session = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
  // Straight into storage: in jsdom, bucket.putText's bytes come from another realm's TextEncoder.
  s3.objects.set('sparcd-next-ana/tagger-keys.json', { body: Buffer.from(JSON.stringify(file)), contentType: 'application/json' });
  return loadKeys(session);
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  localStorage.setItem('sparcd-tagger-move-on', 'off');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** The species listed, each with the key on its row. */
const listed = () =>
  within(screen.getByRole('group', { name: 'All species' }))
    .getAllByRole('button', { pressed: false })
    .map((b) => [b.title.replace(/ \(.*/, ''), b.querySelector('kbd')?.textContent ?? null]);

async function shown(n = 1) {
  const region = screen.getByRole('region', { name: 'Photo' });
  fireEvent.load(await within(region).findByAltText(`Photo ${n}`));
  await waitFor(() => expect(region.getAttribute('data-shown')).toBe('true'));
}
const press = (key: string) => fireEvent.keyDown(document.body, { key });
/** What the receipt says, without the mark before it. */
const receipt = () => screen.getByTestId('receipt').textContent!.replace(/^[^\p{L}]+/u, '');

it('lists each species once, by name, with its own key', async () => {
  render(<Screen loaded={await keys({ numbers: [null, null, 'Urocyon cinereoargenteus'], letters: {} })} />);
  expect(listed()).toEqual([
    ['Black bear', 'B'],
    ['Bobcat', 'L'],
    ['Ghost', 'G'],
    ['Gray fox', '3'],
    ['Mule deer', null],
  ]);
  expect(screen.getAllByRole('button', { name: /^Bobcat/ })).toHaveLength(1);
});

it("the lab's Shift marks the photo Ghost, until the person puts Shift on another species", async () => {
  const list = species.map((s) => (s.name === 'Ghost' ? { ...s, keyBinding: 'Shift' } : s));
  const shift = () => {
    fireEvent.keyDown(document.body, { key: 'Shift', shiftKey: true });
    fireEvent.keyUp(document.body, { key: 'Shift' });
  };
  const { unmount } = render(<Screen list={list} loaded={await keys({ numbers: [], letters: {} })} />);
  expect(listed()).toContainEqual(['Ghost', 'Shift']);
  await shown();
  press('g');
  fireEvent.keyUp(document.body, { key: 'g' });
  expect(receipt()).toBe('');
  shift();
  expect(receipt()).toBe('Photo 1 marked Ghost');
  unmount();

  render(<Screen list={list} loaded={await keys({ numbers: [], letters: { Shift: 'Lynx rufus' } })} />);
  await shown();
  shift();
  expect(receipt()).toBe('Bobcat on photo 1');
});

it('an expired species is on no list and no key, and a tag it has keeps its name', async () => {
  const list = species.map((s) => (s.name === 'Bobcat' ? { ...s, expired: true as const } : s));
  // Both tagged, so the screen opens on photo 1.
  const start = new Map(['m1', 'm2'].map((id) => [id, [speciesTag(species[0])]]));
  render(<Screen list={list} start={start} loaded={await keys({ numbers: ['Lynx rufus'], letters: { x: 'Lynx rufus' } })} />);
  expect(listed().map(([name]) => name)).toEqual(['Black bear', 'Ghost', 'Gray fox', 'Mule deer']);
  expect(screen.getByRole('button', { name: 'Remove Bobcat from this photo' })).toBeTruthy();
  await shown();
  for (const key of ['l', '1', 'x']) press(key);
  expect(receipt()).toBe('');
  press('b');
  expect(receipt()).toBe('Black bear on photo 1');
});

it('a number key tags only once the person sets it, a key pressed again adds one to the count, and 0 stays blank', async () => {
  render(<Screen loaded={await keys({ numbers: [null, null, 'Urocyon cinereoargenteus'], letters: { '𠀀': 'Ursus americanus' } })} />);
  await shown();
  press('1');
  expect(receipt()).toBe('');
  press('3');
  expect(receipt()).toBe('Gray fox on photo 1');
  press('3');
  expect(receipt()).toBe('Gray fox: 2 on photo 1');
  press('l');
  expect(receipt()).toBe('Bobcat on photo 1');
  press('𠀀');
  expect(receipt()).toBe('Black bear on photo 1');
  press('0');
  expect(receipt()).toBe('Photo 1 marked Ghost');
});

it('Shift on its own tags with the species put on it; held for another key, a click or typing, it tags nothing', async () => {
  render(<Screen loaded={await keys({ numbers: [], letters: { Shift: 'Urocyon cinereoargenteus' } })} />);
  expect(listed()).toContainEqual(['Gray fox', 'Shift']);
  await shown();
  const shift = (up: Partial<KeyboardEventInit> = {}) => {
    fireEvent.keyDown(document.body, { key: 'Shift', shiftKey: true });
    fireEvent.keyUp(document.body, { key: 'Shift', ...up });
  };
  // Shift+L is a capital L, which is the lab's Bobcat key as before.
  fireEvent.keyDown(document.body, { key: 'Shift', shiftKey: true });
  fireEvent.keyDown(document.body, { key: 'L', shiftKey: true });
  fireEvent.keyUp(document.body, { key: 'L', shiftKey: true });
  fireEvent.keyUp(document.body, { key: 'Shift' });
  expect(receipt()).toBe('Bobcat on photo 1');
  fireEvent.keyDown(document.body, { key: 'Shift', shiftKey: true });
  fireEvent.pointerDown(document.body);
  fireEvent.keyUp(document.body, { key: 'Shift' });
  expect(receipt()).toBe('Bobcat on photo 1');
  shift();
  expect(receipt()).toBe('Gray fox on photo 1');
  shift();
  expect(receipt()).toBe('Gray fox: 2 on photo 1');
  // Typed into the filter, Shift is for capitals there.
  const filter = screen.getByRole('textbox', { name: 'Filter species' });
  fireEvent.keyDown(filter, { key: 'Shift', shiftKey: true });
  fireEvent.keyUp(filter, { key: 'Shift' });
  expect(receipt()).toBe('Gray fox: 2 on photo 1');
  // A pointer pressed before Shift and let go while it's held.
  fireEvent.pointerDown(document.body);
  fireEvent.keyDown(document.body, { key: 'Shift', shiftKey: true });
  fireEvent.click(document.body);
  fireEvent.keyUp(document.body, { key: 'Shift' });
  expect(receipt()).toBe('Gray fox: 2 on photo 1');
  // → held, Shift pressed before → repeats: the next photo isn't tagged.
  fireEvent.keyDown(document.body, { key: 'ArrowRight' });
  shift();
  fireEvent.keyUp(document.body, { key: 'ArrowRight' });
  expect(receipt()).not.toMatch(/photo 2/);
  await shown(2);
  shift();
  expect(receipt()).toBe('Gray fox on photo 2');
});

it('a count set for one species is not used for the next one on the same photo', async () => {
  render(<Screen loaded={await keys({ numbers: [], letters: {} })} />);
  await shown();
  for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: 'One more' }));
  press('l');
  press('b');
  const count = (name: string) => screen.getByRole('group', { name: `Count of ${name}` }).querySelector('input')!.value;
  expect([count('Bobcat'), count('Black bear')]).toEqual(['5', '1']);
});

it('Shift with no species on it does nothing', async () => {
  render(<Screen loaded={await keys({ numbers: [], letters: {} })} />);
  await shown();
  fireEvent.keyDown(document.body, { key: 'Shift', shiftKey: true });
  fireEvent.keyUp(document.body, { key: 'Shift' });
  expect(receipt()).toBe('');
});

it('says tags waiting to be saved are saved on this computer, and Saving… only while a save runs', async () => {
  const loaded = await keys({ numbers: [], letters: {} });
  const { rerender } = render(<Screen loaded={loaded} status="kept" />);
  const status = () => document.querySelector('[data-save-status]')!.textContent;
  expect(status()).toBe('Saved on this computer');
  rerender(<Screen loaded={loaded} status="saving" />);
  expect(status()).toBe('Saving…');
  rerender(<Screen loaded={loaded} status="saved" />);
  expect(status()).toBe('Saved ✓');
});

it('a tag removed or counted before the photo shows says nothing changed, and a tag pressed then says it tagged nothing', async () => {
  render(<Screen loaded={await keys({ numbers: [], letters: {} })} />);
  await shown();
  press('l');
  press('ArrowRight');
  await shown(2);
  // Back on photo 1 at once: its Bobcat is listed, but the photo hasn't shown again yet.
  press('ArrowLeft');
  fireEvent.click(screen.getByRole('button', { name: 'Remove Bobcat from this photo' }));
  expect(receipt()).toBe("Nothing removed: photo 1 hadn't shown yet.");
  fireEvent.click(within(screen.getByRole('group', { name: 'Count of Bobcat' })).getByRole('button', { name: 'One more' }));
  expect(receipt()).toBe("Count not changed: photo 1 hadn't shown yet.");
  press('b');
  expect(receipt()).toBe("Not tagged: photo 1 hadn't shown yet.");
  await shown();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Bobcat from this photo' }));
  expect(receipt()).toBe('Removed Bobcat from photo 1');
});
