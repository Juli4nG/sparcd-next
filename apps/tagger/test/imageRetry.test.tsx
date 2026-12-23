// @vitest-environment jsdom
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Media } from '@sparcd/bucket';
import type { Card } from '../src/data/card';
import { BigPhoto } from '../src/tag/BigPhoto';
import { Thumb } from '../src/tag/Photo';
import { thumbSlots } from '../src/tag/slots';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const photo = { mediaID: 'a', fileMediatype: 'image/jpeg' } as Media;
// A shared upload has one signed address for each image, the same on every try.
const card = { own: false, imageUrl: async () => 'blob:a' } as unknown as Card;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it('a tile that grows to the bigger image waits its turn again', async () => {
  const sized = { own: false, imageUrl: async (_: string, size: string) => `blob:${size}` } as unknown as Card;
  const { rerender } = render(<Thumb card={sized} mediaID="a" alt="Photo 1" />);
  await wait(200);
  fireEvent.load(screen.getByAltText('Photo 1'));
  // Every place is taken.
  const places = Array.from({ length: 200 }, () => thumbSlots(() => {}, () => {}));
  rerender(<Thumb card={sized} mediaID="a" alt="Photo 1" size="view" />);
  await wait(200);
  expect(screen.queryByAltText('Photo 1')).toBeNull();
  places.forEach((leave) => leave());
  await wait(200);
  expect(screen.getByAltText('Photo 1').getAttribute('src')).toBe('blob:view');
});

it('a tile that grows and shrinks back while others load still waits its turn', async () => {
  const sized = { own: false, imageUrl: async (_: string, size: string) => `blob:${size}` } as unknown as Card;
  const tile = (size: 'thumb' | 'view') => <Thumb card={sized} mediaID="a" alt="Photo 1" size={size} />;
  const { rerender } = render(tile('thumb'));
  await wait(200);
  const places = Array.from({ length: 200 }, () => thumbSlots(() => {}, () => {}));
  rerender(tile('view'));
  await wait(200);
  rerender(tile('thumb'));
  await wait(200);
  expect(screen.queryByAltText('Photo 1')).toBeNull();
  places.forEach((leave) => leave());
  await wait(200);
  expect(screen.getByAltText('Photo 1').getAttribute('src')).toBe('blob:thumb');
});

it.each([
  ['big photo', () => <BigPhoto card={card} photo={photo} alt="Photo 1" filter={undefined} player={createRef()} onShown={() => {}} />],
  ['thumbnail', () => <Thumb card={card} mediaID="a" alt="Photo 1" />],
])('a %s that fails is asked for again at the same address, then offers Try again, which asks again too', async (_, show) => {
  render(show());
  await wait(200);
  const asked = new Set<HTMLElement>();
  for (let i = 0; i < 3; i++) {
    const img = screen.getByAltText('Photo 1');
    asked.add(img);
    fireEvent.error(img);
    await wait(5000);
  }
  // A browser loads an address again only in a new image.
  expect(asked.size).toBe(3);
  fireEvent.click(screen.getByRole('button', { name: 'Try again', hidden: true }));
  await wait(200);
  expect(asked.has(screen.getByAltText('Photo 1'))).toBe(false);
});
