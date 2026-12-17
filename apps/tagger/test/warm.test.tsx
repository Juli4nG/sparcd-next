// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { Card } from '../src/data/card';
import { useWarm } from '../src/tag/Photo';

const url = (id: string) => `https://server.example.org/${id}/view.jpg`;
/** Every image made, and those loading now: given an address, not yet loaded or stopped. */
let made: FakeImage[] = [];
const loading = new Set<FakeImage>();
let most = 0;

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private url = '';
  constructor() {
    made.push(this);
  }
  set src(to: string) {
    this.url = to;
    if (to) loading.add(this);
    else loading.delete(this);
    most = Math.max(most, loading.size);
  }
  get src() {
    return this.url;
  }
  load() {
    loading.delete(this);
    this.onload?.();
  }
}

function Warm({ card, ids }: { card: Card; ids: string[] }) {
  useWarm(card, ids);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Image', FakeImage);
  made = [];
  most = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('a photo loading ahead past its deadline stops before the next starts, so no more than two load at once', async () => {
  const card = { imageUrl: (id: string) => Promise.resolve(url(id)) } as unknown as Card;
  render(<Warm card={card} ids={['a', 'b', 'c', 'd']} />);
  await vi.advanceTimersByTimeAsync(0);
  expect([...loading].map((i) => i.src)).toEqual([url('a'), url('b')]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(made.slice(0, 2).map((i) => i.src)).toEqual(['', '']);
  expect([...loading].map((i) => i.src)).toEqual([url('c'), url('d')]);
  expect(most).toBe(2);
  for (const img of [...loading]) img.load();
});

it('a photo whose address comes only after its deadline is never loaded', async () => {
  const card = { imageUrl: (id: string) => new Promise((resolve) => setTimeout(() => resolve(url(id)), 25_000)) } as unknown as Card;
  render(<Warm card={card} ids={['a']} />);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(made).toEqual([]);
});
