// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Media, Species } from '@sparcd/bucket';
import type { Card } from '../src/data/card';
import type { PhotoTag } from '../src/data/tags';
import { PickTags } from '../src/tag/PickTags';

afterEach(cleanup);

it("shows both sets of tags by the lab's names, and closes only on an answer", () => {
  const species = [
    { name: 'Bobcat', scientificName: 'Lynx rufus', observationType: 'animal' },
    { name: 'Ghost', scientificName: '', observationType: 'blank' },
  ] as Species[];
  const bobcats: PhotoTag = { key: 'Lynx rufus', observationType: 'animal', scientificName: 'Lynx rufus', count: 2 };
  const ghost: PhotoTag = { key: 'blank', observationType: 'blank', scientificName: '', count: 1 };
  const card = { photos: [{ mediaID: 'a' }, { mediaID: 'b' }] as Media[], imageUrl: async () => 'blob:b' } as unknown as Card;
  const onPick = vi.fn();
  render(<PickTags card={card} species={species} conflicts={[{ id: 'b', saved: [bobcats], here: [ghost], at: '' }]} onPick={onPick} />);
  expect(screen.getAllByRole('definition').map((d) => d.textContent)).toEqual(['Bobcat ×2', 'Ghost']);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep the saved tags' }));
  fireEvent.click(screen.getByRole('button', { name: "Use this computer's" }));
  expect(onPick.mock.calls).toEqual([['saved'], ['here']]);
});
