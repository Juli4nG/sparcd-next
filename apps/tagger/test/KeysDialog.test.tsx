// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { signIn, type Session, type Species } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { KeysDialog } from '../src/tag/KeysDialog';
import { loadKeys, type LoadedKeys, type SavedKeys } from '../src/tag/keys';
import { useKeys } from '../src/tag/useKeys';

const sp = (name: string, scientificName: string, keyBinding: string | null, observationType: Species['observationType'] = 'animal'): Species => ({
  name, scientificName, speciesIconURL: '', keyBinding, observationType,
});
const bobcat = sp('Bobcat', 'Lynx rufus', 'L');
const bear = sp('Black bear', 'Ursus americanus', 'B');
const deer = sp('Mule deer', 'Odocoileus hemionus', null);
const fox = sp('Gray fox', 'Urocyon cinereoargenteus', null);
const ghost = sp('Ghost', '', 'G', 'blank');
const species = [bobcat, bear, deer, fox, ghost];
const pickable = [...species].sort((a, b) => a.name.localeCompare(b.name));
const uses = new Map([['Odocoileus hemionus', 5], ['Urocyon cinereoargenteus', 2]]);

function Harness({ loaded, list, onClose }: { loaded: LoadedKeys; list: Species[]; onClose: () => void }) {
  const keys = useKeys(list, loaded);
  const blankName = list.find((s) => s.observationType === 'blank')?.name ?? 'Blank';
  return <KeysDialog keys={keys} pickable={list} uses={uses} blankName={blankName} onClose={onClose} />;
}

let session: Session;
let s3: ReturnType<typeof fakeS3>;
beforeEach(async () => {
  s3 = fakeS3();
  vi.stubGlobal('fetch', s3.fetch);
  session = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The dialog over the person's keys, started from `old`, their keys.json from before, when given. */
async function open({ old, list = pickable }: { old?: SavedKeys; list?: Species[] } = {}) {
  // Straight into storage: in jsdom, bucket.putText's bytes come from another realm's TextEncoder.
  if (old) s3.objects.set('sparcd-next-ana/keys.json', { body: Buffer.from(JSON.stringify(old)), contentType: 'application/json' });
  const onClose = vi.fn();
  render(<Harness loaded={await loadKeys(session)} list={list} onClose={onClose} />);
  return onClose;
}
const setKey = (name: string) => screen.getByRole('button', { name: `Set key for ${name}` });
const row = (name: string) => screen.getByText(name, { selector: 'span' }).closest('li')!;
const caps = (name: string) => [...row(name).querySelectorAll('kbd')].map((k) => k.textContent);
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
const listed = (region: string) =>
  within(screen.getByRole('region', { name: region }))
    .getAllByRole('button', { name: /^Set key for / })
    .map((b) => b.getAttribute('aria-label')!.slice('Set key for '.length));
const stored = (want: SavedKeys) => waitFor(() => expect(JSON.parse(s3.text('sparcd-next-ana/tagger-keys.json'))).toEqual(want));

it('lists the species tagged most first, then the rest, each with its key, and no help lines', async () => {
  await open();
  expect(listed('Tagged most often')).toEqual(['Mule deer', 'Gray fox']);
  expect(listed('Other species')).toEqual(['Black bear', 'Bobcat', 'Ghost']);
  expect(caps('Bobcat')).toEqual(['L']);
  expect(caps('Ghost')).toEqual(['0', 'G']);
  expect(caps('Mule deer')).toEqual([]);
  expect(within(row('Mule deer')).getByText('No key')).toBeTruthy();
  expect(screen.queryByText(/Press a key to tag/)).toBeNull();
  expect(screen.queryByText(/keeps its species/)).toBeNull();
  expect(screen.queryByText(/for now/i)).toBeNull();
});

it('Set key takes the next letter pressed, saves it with the person\'s uploads, and gives focus back', async () => {
  await open();
  fireEvent.click(setKey('Mule deer'));
  expect(within(row('Mule deer')).getByText('Press a letter, a number from 1 to 9, or Shift.')).toBeTruthy();
  expect(document.activeElement?.textContent).toBe('Cancel');
  press('X');
  expect(caps('Mule deer')).toEqual(['X']);
  expect(document.activeElement).toBe(setKey('Mule deer'));
  await stored({ numbers: [], letters: { x: 'Odocoileus hemionus' } });
});

it('a key another species had moves, the dialog says which species lost it, and the lab\'s letter can come back', async () => {
  await open();
  fireEvent.click(setKey('Mule deer'));
  press('l');
  expect(caps('Mule deer')).toEqual(['L']);
  expect(caps('Bobcat')).toEqual([]);
  expect(screen.getByText('Key L moved from Bobcat to Mule deer.')).toBeTruthy();
  await stored({ numbers: [], letters: { l: 'Odocoileus hemionus' } });

  fireEvent.click(within(row('Bobcat')).getByRole('button', { name: "Back to the lab's key, L" }));
  expect(caps('Bobcat')).toEqual(['L']);
  expect(caps('Mule deer')).toEqual([]);
  expect(screen.getByText('Key L moved from Mule deer to Bobcat.')).toBeTruthy();
  expect(within(row('Bobcat')).queryByRole('button', { name: /Back to the lab's key/ })).toBeNull();
  expect(document.activeElement).toBe(setKey('Bobcat'));
  await stored({ numbers: [], letters: {} });
});

it('Shift on its own is a key a species can take; Shift held for a capital gives the letter', async () => {
  await open();
  fireEvent.click(setKey('Mule deer'));
  const target = document.activeElement!;
  fireEvent.keyDown(target, { key: 'Shift', shiftKey: true });
  fireEvent.keyDown(target, { key: 'X', shiftKey: true });
  fireEvent.keyUp(document.activeElement!, { key: 'X', shiftKey: true });
  fireEvent.keyUp(document.activeElement!, { key: 'Shift' });
  expect(caps('Mule deer')).toEqual(['X']);
  fireEvent.click(setKey('Gray fox'));
  fireEvent.keyDown(document.activeElement!, { key: 'Shift', shiftKey: true });
  fireEvent.keyUp(document.activeElement!, { key: 'Shift' });
  expect(caps('Gray fox')).toEqual(['Shift']);
  await stored({ numbers: [], letters: { x: 'Odocoileus hemionus', Shift: 'Urocyon cinereoargenteus' } });
  fireEvent.click(setKey('Mule deer'));
  fireEvent.keyDown(document.activeElement!, { key: 'Shift', shiftKey: true });
  fireEvent.keyUp(document.activeElement!, { key: 'Shift' });
  expect(screen.getByText('Key Shift moved from Gray fox to Mule deer.')).toBeTruthy();
  expect(caps('Mule deer')).toEqual(['Shift']);
  await stored({ numbers: [], letters: { Shift: 'Odocoileus hemionus' } });
});

it('a number is a key like a letter: it takes the species off its lab letter, and Remove takes it off again', async () => {
  await open();
  fireEvent.click(setKey('Black bear'));
  press('2');
  expect(caps('Black bear')).toEqual(['2']);
  expect(within(row('Black bear')).getByRole('button', { name: "Back to the lab's key, B" })).toBeTruthy();
  await stored({ numbers: [null, 'Ursus americanus'], letters: { b: null } });

  fireEvent.click(screen.getByRole('button', { name: 'Remove key from Black bear' }));
  expect(caps('Black bear')).toEqual([]);
  expect(screen.queryByRole('button', { name: 'Remove key from Black bear' })).toBeNull();
  expect(document.activeElement).toBe(setKey('Black bear'));
  await stored({ numbers: [null, null], letters: { b: null } });
});

it('0 stays the blank key, and Escape stops waiting before it closes the dialog', async () => {
  const onClose = await open();
  fireEvent.click(setKey('Gray fox'));
  press('0');
  expect(within(row('Gray fox')).getByText('0 is for Ghost. Press a letter, a number from 1 to 9, or Shift.')).toBeTruthy();
  expect(caps('Ghost')).toEqual(['0', 'G']);
  press('Escape');
  expect(within(row('Gray fox')).getByText('No key')).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  press('Escape');
  expect(onClose).toHaveBeenCalled();
});

it('the filter finds a species, and Enter asks for its key', async () => {
  await open();
  const filter = screen.getByRole('textbox', { name: 'Filter species' });
  expect(document.activeElement).toBe(filter);
  fireEvent.change(filter, { target: { value: 'fox' } });
  fireEvent.keyDown(filter, { key: 'Enter' });
  press('7');
  expect(caps('Gray fox')).toEqual(['7']);
  await stored({ numbers: [null, null, null, null, null, null, 'Urocyon cinereoargenteus'], letters: {} });
});

it('a keys.json from before keeps the number keys the person kept, and a "for now" key tags nothing', async () => {
  await open({ old: { numbers: ['Lynx rufus', null, 'Odocoileus hemionus', null, null, null], letters: {} } });
  expect(caps('Bobcat')).toEqual(['1', 'L']);
  expect(caps('Mule deer')).toEqual(['3']);
  expect(caps('Gray fox')).toEqual([]);
  expect(caps('Black bear')).toEqual(['B']);
});

it('a lab with no blank entry still shows 0 for a blank photo', async () => {
  await open({ list: pickable.filter((s) => s !== ghost) });
  const blank = screen.getByText('Blank').closest('li')!;
  expect([...blank.querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['0']);
  expect(within(blank).queryByRole('button')).toBeNull();
});

it("a key that can't be saved yet still works here, and says so", async () => {
  await open();
  s3.failures.push(403);
  fireEvent.click(setKey('Gray fox'));
  press('f');
  expect(caps('Gray fox')).toEqual(['F']);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', "We couldn't save your keys yet. They work on this computer, and we'll try again with your next change.");
});
