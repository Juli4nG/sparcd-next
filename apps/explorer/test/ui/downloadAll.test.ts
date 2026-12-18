import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@sparcd/bucket';
import { saveBlob } from '../../src/lib/download';
import { downloadAll, letGo, useDownloadAll } from '../../src/lib/downloadAll';
import type { OldServer } from '../../src/old/server';
import { isOldPhotoKey, oldPhotoKey, useOld } from '../../src/old/state';
import { useStore } from '../../src/store';

vi.hoisted(() => {
  Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
});
vi.mock('../../src/lib/thumbs', () => ({ signed: async (_: Session, key: string) => `https://photos.test/${key}` }));
vi.mock('../../src/lib/download', () => ({ saveBlob: vi.fn() }));

const NEXT = 'sparcd-next-liz/Media/a/1.JPG';
/** A photo of the old sign-in there is now. */
const old = () => oldPhotoKey('a-collection', 'Uploads/1.JPG');
const photos = (...keys: string[]) => keys.map((key, i) => ({ key, name: `p${i}.JPG`, time: '2026-05-01 06:00:00' }));
const run = () => useDownloadAll.getState().run;
const person = (code: string) => ({ code }) as Session;
/** A photo as old SPARC'd keeps it: the camera's position in its EXIF, then the image. */
const raw = (image: string) => {
  const segment = (marker: number, payload: string) => [0xff, marker, 0, payload.length + 2, ...new TextEncoder().encode(payload)];
  return Uint8Array.from([0xff, 0xd8, ...segment(0xe1, 'Exif\0\0GPS 31.5 -110.5'), ...segment(0xdb, 'tables'), ...segment(0xda, ''), ...new TextEncoder().encode(image), 0xff, 0xd9]);
};
const zipText = async () => new TextDecoder('latin1').decode(await (vi.mocked(saveBlob).mock.calls[0][1] as Blob).arrayBuffer());
const saved = () => vi.mocked(saveBlob).mock.calls.map(([name]) => name);

/** Lets every photo asked for come through with this status; until then they wait. */
let answer: (status: number) => void;
let file: Uint8Array<ArrayBuffer>;
beforeEach(() => {
  file = raw('the image');
  vi.mocked(saveBlob).mockClear();
  useStore.setState({ session: person('liz') });
  useOld.setState({ server: { photo: (_bucket: string, _key: string, signal: AbortSignal) => fetch('', { signal }) } as unknown as OldServer });
  letGo();
  const status = new Promise<number>((resolve) => (answer = resolve));
  vi.stubGlobal('fetch', (_: string, { signal }: { signal: AbortSignal }) =>
    Promise.race([
      status.then((s) => new Response(file, { status: s })),
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    ]),
  );
});

describe('Download all', () => {
  it.each([
    ['signing out', () => [NEXT], () => useStore.setState({ session: null })],
    ['signing in as someone else', () => [NEXT], () => useStore.setState({ session: person('sue') })],
    ["signing out of old SPARC'd", () => [NEXT, old()], () => useOld.setState({ server: null })],
  ])('%s stops it, and saves nothing', async (_, keys, act) => {
    const going = downloadAll(photos(...keys()), 'liz-photos');
    expect(run()?.state).toBe('running');
    act();
    expect(run()).toBeNull();
    answer(200);
    await going;
    expect(run()).toBeNull();
    expect(saved()).toEqual([]);
  });

  it("goes on through an old sign-out when it holds none of old SPARC'd's photos", async () => {
    expect([NEXT, old()].map(isOldPhotoKey)).toEqual([false, true]);
    const going = downloadAll(photos(NEXT), 'liz-photos');
    useOld.setState({ server: null });
    answer(200);
    await going;
    expect(saved()).toEqual(['liz-photos.zip']);
  });

  it("takes the camera's position out of old photos", async () => {
    const going = downloadAll(photos(old()), 'liz-photos');
    answer(200);
    await going;
    expect(await zipText()).toContain('the image');
    expect(await zipText()).not.toMatch(/Exif|GPS/);
  });

  it("leaves out an old file it can't take the position out of", async () => {
    file = new TextEncoder().encode('GPS 31.5 -110.5, and no photo');
    const going = downloadAll(photos(NEXT, old()), 'liz-photos');
    answer(200);
    await going;
    expect(saved()).toEqual(['liz-photos.zip']);
    expect(run()).toMatchObject({ state: 'short', total: 2, items: [{ name: 'p1.JPG' }] });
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
