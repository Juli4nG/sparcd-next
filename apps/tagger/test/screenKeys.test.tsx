// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Deployment, Media, Observation, Session, Species } from '@sparcd/bucket';
import type { Card } from '../src/data/card';
import type { PhotoTag } from '../src/data/tags';
import type { Tagging } from '../src/data/useTagging';
import type { SavedKeys } from '../src/tag/keys';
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
const tagged = (mediaID: string, scientificName: string): Observation => ({
  observationID: mediaID, deploymentID: 'owl_0', mediaID, eventStart: 'x', eventEnd: 'x', observationLevel: 'media', observationType: 'animal', scientificName,
});
const card: Card = {
  deployment: { deploymentID: 'owl_1', locationID: 'owl' } as Deployment,
  photos: [photo(1), photo(2)],
  tags: new Map(),
  own: true,
  imageUrl: () => Promise.resolve('blob:photo'),
  // The site's earlier upload tagged Mule deer most, then Gray fox.
  site: { cards: new Set(['owl_0', 'owl_1']), observations: [tagged('a', 'Odocoileus hemionus'), tagged('b', 'Odocoileus hemionus'), tagged('c', 'Urocyon cinereoargenteus')] },
};

function Screen({ saved }: { saved: SavedKeys }) {
  const [tags, setTags] = useState(new Map<string, PhotoTag[]>());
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
    status: 'idle',
    saveNow: () => {},
  } as Tagging;
  return <SimpleTag session={{ code: 'ana' } as Session} species={species} card={card} title="Owl" phoneTitle="Owl" tagging={tagging} back="#" savedKeys={{ saved, start: [] }} />;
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

const common = () =>
  within(screen.getByRole('group', { name: 'Common species' }))
    .getAllByRole('button', { pressed: false })
    .map((b) => [b.title.replace(/ \(.*/, ''), b.querySelector('kbd')?.textContent ?? null]);

async function shown() {
  const region = screen.getByRole('region', { name: 'Photo' });
  fireEvent.load(await within(region).findByAltText('Photo 1'));
  await waitFor(() => expect(region.getAttribute('data-shown')).toBe('true'));
}
const press = (key: string) => fireEvent.keyDown(document.body, { key });
/** What the receipt says, without the mark before it. */
const receipt = () => screen.getByTestId('receipt').textContent!.replace(/^[^\p{L}]+/u, '');

it('shows the common species, tagged most here first, each with its own key and never a number by its place', () => {
  render(<Screen saved={{ numbers: [null, null, 'Urocyon cinereoargenteus'], letters: {} }} />);
  expect(common()).toEqual([
    ['Mule deer', null],
    ['Gray fox', '3'],
    ['Bobcat', 'L'],
    ['Black bear', 'B'],
  ]);
});

it('a number key tags only once the person sets it, a key pressed again adds one to the count, and 0 stays blank', async () => {
  render(<Screen saved={{ numbers: [null, null, 'Urocyon cinereoargenteus'], letters: {} }} />);
  await shown();
  press('1');
  expect(receipt()).toBe('');
  press('3');
  expect(receipt()).toBe('Gray fox on photo 1');
  press('3');
  expect(receipt()).toBe('Gray fox: 2 on photo 1');
  press('l');
  expect(receipt()).toBe('Bobcat on photo 1');
  press('0');
  expect(receipt()).toBe('Photo 1 marked Ghost');
});
