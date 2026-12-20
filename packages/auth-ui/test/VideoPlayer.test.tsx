import { createRef } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VideoPlayer, type VideoHandle } from '../src/app/VideoPlayer';
import { rememberSpeed } from '../src/app/videoControls';

// jsdom has no media playback, layout or full screen; these stand in for what the player reads.
type Media = { paused: boolean; time: number };
const media = new WeakMap<HTMLMediaElement, Media>();
const of = (v: HTMLMediaElement) => media.get(v) ?? media.set(v, { paused: true, time: 0 }).get(v)!;
const proto = HTMLMediaElement.prototype;
const saved = Object.getOwnPropertyDescriptors(proto);

beforeEach(() => {
  Object.defineProperties(proto, {
    paused: { configurable: true, get() { return of(this).paused; } },
    ended: { configurable: true, get: () => false },
    duration: { configurable: true, get: () => 30 },
    currentTime: { configurable: true, get() { return of(this).time; }, set(t: number) { of(this).time = t; } },
  });
  proto.play = vi.fn(function (this: HTMLMediaElement) {
    of(this).paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  proto.pause = vi.fn(function (this: HTMLMediaElement) {
    of(this).paused = true;
    this.dispatchEvent(new Event('pause'));
  });
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
  globalThis.PointerEvent ??= class extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  } as typeof PointerEvent;
});

afterEach(() => {
  cleanup();
  Object.defineProperties(proto, saved);
  rememberSpeed(1);
  vi.useRealTimers();
});

const video = () => document.querySelector('video')!;
const bar = () => screen.getByRole('slider', { name: 'Seek' });
const controls = () => bar().parentElement!;
const loaded = () => act(() => void video().dispatchEvent(new Event('durationchange')));

it('labels every control, and Tab reaches each in order', () => {
  render(<VideoPlayer src="a.mp4" label="Video 3" />);
  loaded();
  expect(screen.getByRole('group', { name: 'Video 3' })).toBeTruthy();
  const tabbable = [...document.querySelectorAll<HTMLElement>('button, [tabindex]')].filter((el) => el.tabIndex >= 0);
  expect(tabbable.map((el) => el.getAttribute('aria-label'))).toEqual(['Seek', 'Play', 'Slower', 'Faster', 'Full screen']);
});

it('plays and pauses, and says which the button does next', () => {
  render(<VideoPlayer src="a.mp4" label="Video" />);
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(video().paused).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(video().paused).toBe(true);
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
});

it('steps the speed, stops at 4×, and the next video starts at the speed picked', () => {
  const { unmount } = render(<VideoPlayer src="a.mp4" label="Video" />);
  const faster = screen.getByRole('button', { name: 'Faster' });
  fireEvent.click(faster);
  expect(video().playbackRate).toBe(1.5);
  expect(controls().textContent).toContain('1½×');
  for (let i = 0; i < 4; i++) fireEvent.click(faster);
  expect(video().playbackRate).toBe(4);
  expect(faster.getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('status').textContent).toBe('Speed 4×');
  unmount();

  render(<VideoPlayer src="b.mp4" label="Video" />);
  expect(video().playbackRate).toBe(4);
  expect(video().defaultPlaybackRate).toBe(4);
  const slower = screen.getByRole('button', { name: 'Slower' });
  for (let i = 0; i < 6; i++) fireEvent.click(slower);
  expect(video().playbackRate).toBe(0.25);
  expect(slower.getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('button', { name: 'Faster' }).hasAttribute('aria-disabled')).toBe(false);
});

it('keeps its own keys on the seek bar from the page, and lets every other key through', () => {
  render(<VideoPlayer src="a.mp4" label="Video" />);
  loaded();
  const page: string[] = [];
  const onKey = (e: KeyboardEvent) => page.push(e.key);
  window.addEventListener('keydown', onKey);
  try {
    fireEvent.keyDown(bar(), { key: 'ArrowRight' });
    expect(video().currentTime).toBe(1);
    fireEvent.keyDown(bar(), { key: 'PageUp' });
    expect(video().currentTime).toBe(6);
    fireEvent.keyDown(bar(), { key: 'ArrowLeft' });
    expect(video().currentTime).toBe(5);
    fireEvent.keyDown(bar(), { key: 'End' });
    expect(video().currentTime).toBe(30);
    fireEvent.keyDown(bar(), { key: 'Home' });
    expect(video().currentTime).toBe(0);
    fireEvent.keyDown(bar(), { key: ' ' });
    expect(video().paused).toBe(false);
    expect(page).toEqual([]);

    // A button presses itself on Space and Enter.
    const faster = screen.getByRole('button', { name: 'Faster' });
    fireEvent.keyDown(faster, { key: ' ' });
    fireEvent.keyDown(faster, { key: 'Enter' });
    expect(page).toEqual([]);

    // Tagging keys, and the keys the page gives to a focused button, reach the page.
    fireEvent.keyDown(bar(), { key: 'l' });
    fireEvent.keyDown(bar(), { key: '3' });
    fireEvent.keyDown(faster, { key: 'l' });
    fireEvent.keyDown(faster, { key: 'ArrowRight' });
    fireEvent.keyDown(bar(), { key: 'ArrowLeft', altKey: true });
    expect(page).toEqual(['l', '3', 'l', 'ArrowRight', 'ArrowLeft']);
    expect(video().currentTime).toBe(0);
  } finally {
    window.removeEventListener('keydown', onKey);
  }
});

it('seeks to where the bar is pressed and follows a drag', () => {
  render(<VideoPlayer src="a.mp4" label="Video" />);
  loaded();
  const el = bar();
  let captured = false;
  el.getBoundingClientRect = () => ({ left: 100, width: 300 }) as DOMRect;
  el.setPointerCapture = () => void (captured = true);
  el.hasPointerCapture = () => captured;
  fireEvent.pointerDown(el, { clientX: 175, button: 0, pointerId: 1 });
  expect(video().currentTime).toBe(7.5);
  fireEvent.pointerMove(el, { clientX: 250, pointerId: 1 });
  expect(video().currentTime).toBe(15);
  fireEvent.pointerMove(el, { clientX: 900, pointerId: 1 });
  expect(video().currentTime).toBe(30);
  expect(el.getAttribute('aria-valuetext')).toBe('0:30 of 0:30');
});

it('shows the controls while paused and hides them a moment after the pointer stops while playing', () => {
  vi.useFakeTimers();
  render(<VideoPlayer src="a.mp4" label="Video" />);
  const hidden = () => controls().className.includes('opacity-0');
  expect(hidden()).toBe(false);
  fireEvent.pointerDown(controls());
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(hidden()).toBe(false);
  act(() => void vi.advanceTimersByTime(2500));
  expect(hidden()).toBe(true);
  // A tap on the picture brings them back; it doesn't pause.
  fireEvent.pointerDown(video(), { pointerType: 'touch' });
  fireEvent.click(video());
  expect(hidden()).toBe(false);
  expect(video().paused).toBe(false);
  act(() => void vi.advanceTimersByTime(2500));
  expect(hidden()).toBe(true);
  // A click with the mouse pauses, and paused they stay.
  fireEvent.pointerDown(video(), { pointerType: 'mouse' });
  fireEvent.click(video());
  expect(video().paused).toBe(true);
  act(() => void vi.advanceTimersByTime(5000));
  expect(hidden()).toBe(false);
});

it('keeps the controls up while a key has put focus on them', () => {
  vi.useFakeTimers();
  render(<VideoPlayer src="a.mp4" label="Video" />);
  loaded();
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  act(() => bar().focus());
  act(() => void vi.advanceTimersByTime(5000));
  expect(controls().className.includes('opacity-0')).toBe(false);
  act(() => bar().blur());
  expect(controls().className.includes('opacity-0')).toBe(true);
});

it('picks up where it was when its link is signed again', () => {
  const { rerender } = render(<VideoPlayer src="a.mp4?sig=1" label="Video" />);
  loaded();
  video().currentTime = 12;
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  rerender(<VideoPlayer src="a.mp4?sig=2" label="Video" />);
  // A new source starts over, paused, until its metadata is in.
  of(video()).paused = true;
  video().currentTime = 0;
  act(() => void video().dispatchEvent(new Event('loadedmetadata')));
  expect(video().currentTime).toBe(12);
  expect(video().paused).toBe(false);
  expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
});

it('keeps the seek bar off until the length is known and finite', () => {
  render(<VideoPlayer src="a.mp4" label="Video" />);
  const off = () => [bar().tabIndex, bar().getAttribute('aria-disabled'), bar().getAttribute('aria-valuemax'), bar().getAttribute('aria-valuetext')];
  expect(off()).toEqual([-1, 'true', '0', null]);
  Object.defineProperty(proto, 'duration', { configurable: true, get: () => Infinity });
  loaded();
  expect(off()).toEqual([-1, 'true', '0', null]);
  fireEvent.keyDown(bar(), { key: 'End' });
  expect(video().currentTime).toBe(0);
  Object.defineProperty(proto, 'duration', { configurable: true, get: () => 30 });
  loaded();
  expect(off()).toEqual([0, null, '30', '0:00 of 0:30']);
});

it('hands focus to Play when the seek bar turns off under it, and then leaves its keys to the page', () => {
  render(<VideoPlayer src="a.mp4" label="Video" />);
  loaded();
  act(() => bar().focus());
  // As in Chromium, an element taken out of the Tab order loses focus at once.
  const removeAttribute = Element.prototype.removeAttribute;
  const blurring = vi.spyOn(Element.prototype, 'removeAttribute').mockImplementation(function (this: Element, name: string) {
    if (name === 'tabindex' && document.activeElement === this) (this as HTMLElement).blur();
    removeAttribute.call(this, name);
  });
  try {
    Object.defineProperty(proto, 'duration', { configurable: true, get: () => NaN });
    loaded();
  } finally {
    blurring.mockRestore();
  }
  expect(bar().hasAttribute('tabindex')).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Play' }));
  const page: string[] = [];
  const onKey = (e: KeyboardEvent) => page.push(e.key);
  window.addEventListener('keydown', onKey);
  try {
    fireEvent.keyDown(bar(), { key: ' ' });
    fireEvent.keyDown(bar(), { key: 'ArrowRight' });
  } finally {
    window.removeEventListener('keydown', onKey);
  }
  expect(video().paused).toBe(true);
  expect(page).toEqual([' ', 'ArrowRight']);
});

it('pausing while a new link loads keeps it from playing on', () => {
  const { rerender } = render(<VideoPlayer src="a.mp4?sig=1" label="Video" />);
  loaded();
  video().currentTime = 12;
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  rerender(<VideoPlayer src="a.mp4?sig=2" label="Video" />);
  // The reload pauses it without a pause event, so the button still says Pause, and means it.
  of(video()).paused = true;
  video().currentTime = 0;
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(proto.play).toHaveBeenCalledTimes(1);
  act(() => void video().dispatchEvent(new Event('loadedmetadata')));
  expect(video().currentTime).toBe(12);
  expect(video().paused).toBe(true);
  expect(proto.play).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
});

it("a page's own key plays and pauses through the player, a new link loading included", () => {
  const handle = createRef<VideoHandle>();
  const { rerender, unmount } = render(<VideoPlayer src="a.mp4?sig=1" label="Video" handle={handle} />);
  loaded();
  act(() => handle.current!.toggle());
  expect(video().paused).toBe(false);
  expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  video().currentTime = 12;
  rerender(<VideoPlayer src="a.mp4?sig=2" label="Video" handle={handle} />);
  of(video()).paused = true;
  video().currentTime = 0;
  act(() => handle.current!.toggle());
  act(() => void video().dispatchEvent(new Event('loadedmetadata')));
  expect(video().currentTime).toBe(12);
  expect(video().paused).toBe(true);
  expect(proto.play).toHaveBeenCalledTimes(1);
  unmount();
  expect(handle.current).toBeNull();
});

it('on an iPhone hands the loaded video to its own player, and a refusal changes nothing', () => {
  Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false });
  render(<VideoPlayer src="a.mp4" label="Video" />);
  expect(screen.queryByRole('button', { name: 'Full screen' })).toBeNull();
  const v = video() as HTMLVideoElement & { webkitSupportsFullscreen: boolean; webkitEnterFullscreen: () => void };
  v.webkitSupportsFullscreen = true;
  v.webkitEnterFullscreen = vi.fn(() => {
    throw new DOMException('not now', 'InvalidStateError');
  });
  act(() => void v.dispatchEvent(new Event('loadedmetadata')));
  fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
  expect(v.webkitEnterFullscreen).toHaveBeenCalled();
});

it('goes full screen over a page that is full screen already', () => {
  render(<VideoPlayer src="a.mp4" label="Video" />);
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: document.documentElement });
  act(() => void document.dispatchEvent(new Event('fullscreenchange')));
  const root = screen.getByRole('group');
  root.requestFullscreen = vi.fn(() => Promise.resolve());
  document.exitFullscreen = vi.fn(() => Promise.resolve());
  fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
  expect(root.requestFullscreen).toHaveBeenCalled();
  expect(document.exitFullscreen).not.toHaveBeenCalled();
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
});

it('goes full screen with its controls, and back', () => {
  render(<VideoPlayer src="a.mp4" label="Video" />);
  const root = screen.getByRole('group');
  root.requestFullscreen = vi.fn(() => Promise.reject(new TypeError('refused')));
  fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
  root.requestFullscreen = vi.fn(() => Promise.resolve());
  fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
  expect(root.requestFullscreen).toHaveBeenCalled();
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: root });
  document.exitFullscreen = vi.fn(() => Promise.resolve());
  act(() => void document.dispatchEvent(new Event('fullscreenchange')));
  fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
  expect(document.exitFullscreen).toHaveBeenCalled();
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
  act(() => void document.dispatchEvent(new Event('fullscreenchange')));
  expect(screen.getByRole('button', { name: 'Full screen' })).toBeTruthy();
});
