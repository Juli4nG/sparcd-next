// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { signIn, type Session, type Species } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { KeysDialog } from '../src/tag/KeysDialog';
import { readKeys, type SavedKeys } from '../src/tag/keys';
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

function Harness({ session, saved, onClose }: { session: Session; saved: SavedKeys | null; onClose: () => void }) {
  const keys = useKeys(session, species, { saved, start: [] });
  return <KeysDialog keys={keys} pickable={pickable} uses={uses} blankName="Ghost" onClose={onClose} />;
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

const open = (saved: SavedKeys | null = null) => {
  const onClose = vi.fn();
  render(<Harness session={session} saved={saved} onClose={onClose} />);
  return onClose;
};
const setKey = (name: string) => screen.getByRole('button', { name: `Set key for ${name}` });
const row = (name: string) => screen.getByText(name, { selector: 'span' }).closest('li')!;
const caps = (name: string) => [...row(name).querySelectorAll('kbd')].map((k) => k.textContent);
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
const listed = (region: string) =>
  within(screen.getByRole('region', { name: region }))
    .getAllByRole('button', { name: /^Set key for / })
    .map((b) => b.getAttribute('aria-label')!.slice('Set key for '.length));
const stored = (want: SavedKeys) => waitFor(async () => expect(await readKeys(session.bucket)).toEqual(want));

it('lists the species tagged most first, then the rest, each with its key, and no help lines', () => {
  open();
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
  open();
  fireEvent.click(setKey('Mule deer'));
  expect(within(row('Mule deer')).getByText('Press a letter, or a number from 1 to 9.')).toBeTruthy();
  expect(document.activeElement?.textContent).toBe('Cancel');
  press('X');
  expect(caps('Mule deer')).toEqual(['X']);
  expect(document.activeElement).toBe(setKey('Mule deer'));
  await stored({ numbers: [], letters: { x: 'Odocoileus hemionus' } });
});

it('a key another species had moves, the dialog says which species lost it, and the lab\'s letter can come back', async () => {
  open();
  fireEvent.click(setKey('Mule deer'));
  press('l');
  expect(caps('Mule deer')).toEqual(['L']);
  expect(caps('Bobcat')).toEqual([]);
  expect(screen.getByText('Key L moved from Bobcat to Mule deer.')).toBeTruthy();

  fireEvent.click(within(row('Bobcat')).getByRole('button', { name: "Back to the lab's key, L" }));
  expect(caps('Bobcat')).toEqual(['L']);
  expect(caps('Mule deer')).toEqual([]);
  expect(screen.getByText('Key L moved from Mule deer to Bobcat.')).toBeTruthy();
  expect(within(row('Bobcat')).queryByRole('button', { name: /Back to the lab's key/ })).toBeNull();
  await stored({ numbers: [], letters: {} });
});

it('a number is a key like a letter: it takes the species off its lab letter, and Remove takes it off again', async () => {
  open();
  fireEvent.click(setKey('Black bear'));
  press('2');
  expect(caps('Black bear')).toEqual(['2']);
  expect(within(row('Black bear')).getByRole('button', { name: "Back to the lab's key, B" })).toBeTruthy();
  await stored({ numbers: [null, 'Ursus americanus'], letters: { b: null } });

  fireEvent.click(screen.getByRole('button', { name: 'Remove key from Black bear' }));
  expect(caps('Black bear')).toEqual([]);
  expect(screen.queryByRole('button', { name: 'Remove key from Black bear' })).toBeNull();
  await stored({ numbers: [null, null], letters: { b: null } });
});

it('0 stays the blank key, and Escape stops waiting before it closes the dialog', () => {
  const onClose = open();
  fireEvent.click(setKey('Gray fox'));
  press('0');
  expect(within(row('Gray fox')).getByText('0 is for Ghost. Press a letter, or a number from 1 to 9.')).toBeTruthy();
  expect(caps('Ghost')).toEqual(['0', 'G']);
  press('Escape');
  expect(within(row('Gray fox')).getByText('No key')).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  press('Escape');
  expect(onClose).toHaveBeenCalled();
});

it('the filter finds a species, and Enter asks for its key', () => {
  open();
  const filter = screen.getByRole('textbox', { name: 'Filter species' });
  expect(document.activeElement).toBe(filter);
  fireEvent.change(filter, { target: { value: 'fox' } });
  fireEvent.keyDown(filter, { key: 'Enter' });
  press('7');
  expect(caps('Gray fox')).toEqual(['7']);
});

it('a keys.json from before keeps the number keys the person kept, and a "for now" key tags nothing', () => {
  open({ numbers: ['Lynx rufus', null, 'Odocoileus hemionus', null, null, null], letters: {} });
  expect(caps('Bobcat')).toEqual(['1', 'L']);
  expect(caps('Mule deer')).toEqual(['3']);
  expect(caps('Gray fox')).toEqual([]);
  expect(caps('Black bear')).toEqual(['B']);
});

it("a key that can't be saved yet still works here, and says so", async () => {
  open();
  s3.failures.push(403);
  fireEvent.click(setKey('Gray fox'));
  press('f');
  expect(caps('Gray fox')).toEqual(['F']);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', "We couldn't save your keys yet. They work on this computer, and we'll try again with your next change.");
});
