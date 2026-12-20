import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@sparcd/bucket';
import { buildModel } from '../../src/data';
import { REREAD_MS, camtrapFiles, checkForUploads, rereadWhenShown, startReading } from '../../src/lib/opening';
import { filtered } from '../../src/lib/useView';
import type { Tell } from '../../src/read/reader';
import { useStore } from '../../src/store';
import { deployment, media, person } from '../support/fixtures';

const tab = vi.hoisted(() => Object.assign(new EventTarget(), { visibilityState: 'visible' }));
const saved = vi.hoisted(() => new Map<string, string>());
vi.hoisted(() => {
  Object.assign(globalThis, {
    document: tab,
    localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: () => {}, removeItem: () => {} },
  });
});

class FakeWorker {
  static last: FakeWorker;
  asked: { ask: string; [key: string]: unknown }[] = [];
  ended = false;
  onmessage: ((e: { data: Tell }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(message: { ask: string }) {
    this.asked.push(message);
  }
  terminate() {
    this.ended = true;
  }
  tell(...messages: Tell[]) {
    for (const data of messages) this.onmessage!({ data });
  }
}
vi.stubGlobal('Worker', FakeWorker);

const ana = person('Ana', 'ana')
  .upload('u1', { deployments: [deployment('AA01', 'Ridge', 31.8, -110.6)], media: [media('u1', 'a.jpg', 'AA01'), media('u1', 'b.jpg', 'AA01')] })
  .build();
const { photos, detections, ...rest } = buildModel([ana], []);
const settings = { lab: { title: 'Example Wildlife Lab', timeZone: 'America/Phoenix', shareLicenses: [] }, species: [] };
const model = (build: number, checking = false, checkedAt = Date.now()): Tell[] => [
  { tell: 'photos', photos: photos.slice(0, 1) },
  { tell: 'photos', photos: photos.slice(1) },
  { tell: 'detections', detections },
  { tell: 'model', build, settings, rest, failed: [], checkedAt, checking },
];

const sessionOf = (admin: boolean) => ({ code: 'ana', name: 'Ana', parts: { login: 'ana', password: 'pw', who: { admin } } }) as unknown as Session;
const session = sessionOf(true);
const worker = () => FakeWorker.last;
const state = () => useStore.getState();
const any = {} as never;
let stop = () => {};

beforeEach(() => {
  stop();
  saved.clear();
  state().setSession(session);
  stop = startReading(session);
});

describe('reading the lab', () => {
  it('puts the pieces together, and goes on checking behind what was kept', () => {
    expect(state()).toMatchObject({ checking: true, model: null });
    worker().tell({ tell: 'progress', done: null }, ...model(1, true, 5));
    expect(state()).toMatchObject({ checking: true, checkedAt: 5, build: 1 });
    expect(state().model!.photos).toHaveLength(2);
    worker().tell({ tell: 'progress', done: 0.4 });
    expect(state()).toMatchObject({ checking: true, progress: 0.4 });
    worker().tell(...model(2));
    expect(state()).toMatchObject({ checking: false, build: 2 });
    expect(state().model!.photos).toHaveLength(2);
  });

  it('keeps lists only for a kept sign-in, under what it may read and never its password', () => {
    expect(worker().asked[0]).toMatchObject({ ask: 'open', keep: null });
    const keepOf = (admin: boolean) => {
      startReading(sessionOf(admin))();
      return worker().asked[0].keep as string;
    };
    saved.set('sparcd-next.signin', JSON.stringify({ login: 'ana', password: 'pw', keep: true, rev: 0 }));
    expect(keepOf(true)).toContain('ana');
    expect(keepOf(true)).not.toContain('pw');
    expect(keepOf(false)).not.toBe(keepOf(true));
  });

  it('keeps what is shown when the network fails, and drops it when the login is refused', () => {
    worker().tell(...model(1));
    checkForUploads();
    worker().tell({ tell: 'failed', refused: false });
    expect(state()).toMatchObject({ checking: false, checkError: 'Check your internet connection and try again.' });
    expect(state().model).not.toBeNull();
    checkForUploads();
    expect(state().checkError).toBeNull();
    worker().tell({ tell: 'failed', refused: true });
    expect(state().model).toBeNull();
  });

  it('starts another worker when asked again after one that could not be loaded', () => {
    const old = { people: [] } as never;
    state().setOld(old);
    const dead = worker();
    dead.onerror!();
    expect([dead.ended, state().checking, state().checkError]).toEqual([true, false, 'Check your internet connection and try again.']);
    checkForUploads();
    expect(worker()).not.toBe(dead);
    expect(worker().asked.map((m) => m.ask)).toEqual(['open', 'old']);
    worker().tell(...model(1));
    expect(state().model).not.toBeNull();
    dead.tell(...model(9));
    expect(state().build).toBe(1);
  });

  it('asks once at a time, and leaves the view alone when nothing changed', () => {
    worker().tell(...model(1, false, 5));
    const before = state().model;
    checkForUploads();
    checkForUploads();
    expect(worker().asked.map((m) => m.ask)).toEqual(['open', 'check']);
    worker().tell({ tell: 'same', failed: ['Ben'], checkedAt: 9 });
    expect(state()).toMatchObject({ checking: false, checkedAt: 9, failed: ['Ben'] });
    expect(state().model).toBe(before);
  });

  it('reads again when the tab is shown after a minute, and not before', () => {
    worker().tell(...model(1));
    const stopWaiting = rereadWhenShown();
    tab.dispatchEvent(new Event('visibilitychange'));
    expect(worker().asked).toHaveLength(1);
    useStore.setState({ checkedAt: Date.now() - REREAD_MS });
    tab.dispatchEvent(new Event('visibilitychange'));
    expect(worker().asked).toHaveLength(2);
    stopWaiting();
  });

  it('passes old data on, and its sign-out', () => {
    const old = { people: [] } as never;
    state().setOld(old);
    state().setOld(null);
    expect(worker().asked.slice(1)).toEqual([{ ask: 'old', old }, { ask: 'old', old: null }]);
  });

  it('lets nothing land after a sign-out, and ends a download under way', async () => {
    const w = worker();
    w.tell(...model(1));
    const files = camtrapFiles(1, any, any, any);
    stop();
    await expect(files).rejects.toThrow();
    state().setSession(null);
    w.tell(...model(2));
    expect([w.ended, state().model]).toEqual([true, null]);
  });

  it('gives each download its own files', async () => {
    worker().tell(...model(3));
    const one = camtrapFiles(3, any, any, any);
    const two = camtrapFiles(3, any, any, any);
    const asks = worker().asked.filter((m) => m.ask === 'camtrap');
    expect(asks.map((m) => m.build)).toEqual([3, 3]);
    worker().tell({ tell: 'camtrap', id: asks[1].id as number, files: { b: '2' } }, { tell: 'camtrap', id: asks[0].id as number, files: null });
    await expect(two).resolves.toEqual({ b: '2' });
    await expect(one).rejects.toThrow();
  });

  it('leaves no filtered view behind at sign-out', () => {
    worker().tell(...model(1));
    const { model: shown, filters } = state();
    const before = filtered(shown!, filters);
    state().setSession(null);
    expect(filtered(shown!, filters)).not.toBe(before);
  });
});
