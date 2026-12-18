import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@sparcd/bucket';
import { saveBlob } from '../../src/lib/download';
import { downloadAll, letGo, useDownloadAll } from '../../src/lib/downloadAll';
import type { OldServer } from '../../src/old/server';
import { isOldPhotoKey, useOld } from '../../src/old/state';
import { useStore } from '../../src/store';

vi.hoisted(() => {
  Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
});
vi.mock('../../src/lib/thumbs', () => ({ signed: async (_: Session, key: string) => `https://photos.test/${key}` }));
vi.mock('../../src/lib/download', () => ({ saveBlob: vi.fn() }));

const NEXT = 'sparcd-next-liz/Media/a/1.JPG';
const OLD = 'old:0/a-collection/Uploads/1.JPG';
const photos = (...keys: string[]) => keys.map((key, i) => ({ key, name: `p${i}.JPG`, time: '2026-05-01 06:00:00' }));
const run = () => useDownloadAll.getState().run;
const person = (code: string) => ({ code }) as Session;
const saved = () => vi.mocked(saveBlob).mock.calls.map(([name]) => name);

/** Lets every photo asked for come through with this status; until then they wait. */
let answer: (status: number) => void;
beforeEach(() => {
  vi.mocked(saveBlob).mockClear();
  useStore.setState({ session: person('liz') });
  useOld.setState({ server: {} as OldServer });
  letGo();
  const status = new Promise<number>((resolve) => (answer = resolve));
  vi.stubGlobal('fetch', (_: string, { signal }: { signal: AbortSignal }) =>
    Promise.race([
      status.then((s) => new Response('photo', { status: s })),
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    ]),
  );
});

describe('Download all', () => {
  it.each([
    ['signing out', [NEXT], () => useStore.setState({ session: null })],
    ['signing in as someone else', [NEXT], () => useStore.setState({ session: person('sue') })],
    ["signing out of old SPARC'd", [NEXT, OLD], () => useOld.setState({ server: null })],
  ])('%s stops it, and saves nothing', async (_, keys, act) => {
    const going = downloadAll(photos(...keys), 'liz-photos');
    expect(run()?.state).toBe('running');
    act();
    expect(run()).toBeNull();
    answer(200);
    await going;
    expect(run()).toBeNull();
    expect(saved()).toEqual([]);
  });

  it("goes on through an old sign-out when it holds none of old SPARC'd's photos", async () => {
    expect([NEXT, OLD].map(isOldPhotoKey)).toEqual([false, true]);
    const going = downloadAll(photos(NEXT), 'liz-photos');
    useOld.setState({ server: null });
    answer(200);
    await going;
    expect(saved()).toEqual(['liz-photos.zip']);
  });

  it('keeps what it could not fetch only while its person is signed in', async () => {
    const going = downloadAll(photos(NEXT), 'liz-photos');
    answer(404);
    await going;
    expect(run()).toMatchObject({ state: 'short', total: 1 });
    useStore.setState({ session: null });
    expect(run()).toBeNull();
  });

  it('one that was stopped leaves the next alone', async () => {
    const first = downloadAll(photos(NEXT), 'liz-photos');
    useStore.setState({ session: person('sue') });
    const second = downloadAll(photos(NEXT), 'sue-photos');
    await first;
    expect(run()?.state).toBe('running');
    answer(200);
    await second;
    expect(saved()).toEqual(['sue-photos.zip']);
  });
});
