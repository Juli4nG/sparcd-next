import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { GIVE_UP, zipItems, zipPhotos, type ZipItem } from '../../src/lib/zipPhotos';
import { deployment, media, modelOf, person } from '../support/fixtures';

type Taken = { site: string; timestamp: string; fileName: string };
const photo = (site: string, timestamp: string, fileName: string): Taken => ({ site, timestamp, fileName });
/** Each photo in an upload of its own, as two cards can hold the same file name. */
const model = (photos: Taken[]) =>
  modelOf(
    photos.reduce(
      (p, { site, timestamp, fileName }, i) => p.upload(`u${i}`, { deployments: [deployment(site, '', null, null)], media: [media(`u${i}`, fileName, site, timestamp)] }),
      person(),
    ),
  );
const key = (i: number) => `k${i}`;

describe('zipItems', () => {
  it('names each file by its location, its time on the camera and its name on the card', () => {
    const m = model([photo('WHE19', '2026-07-06T20:39:03-07:00', 'IMG_0042.JPG'), photo('0000', '', 'IMG_1.JPG'), photo('a/b', '2026-07-06T20:39:03', 'c:d.JPG')]);
    expect(zipItems(m, [2, 0, 1], key)).toEqual([
      { key: 'k2', name: 'a-b_2026-07-06_203903_c-d.JPG', time: '2026-07-06 20:39:03' },
      { key: 'k0', name: 'WHE19_2026-07-06_203903_IMG_0042.JPG', time: '2026-07-06 20:39:03' },
      { key: 'k1', name: 'IMG_1.JPG', time: '' },
    ]);
  });

  it('numbers names that are the same, whatever their case', () => {
    const at = '2026-07-06T20:39:03';
    const names = zipItems(model([photo('WHE19', at, 'A.JPG'), photo('WHE19', at, 'a.jpg'), photo('WHE19', at, 'A.JPG')]), [0, 1, 2], key).map((i) => i.name);
    expect(names).toEqual(['WHE19_2026-07-06_203903_A.JPG', 'WHE19_2026-07-06_203903_a (2).jpg', 'WHE19_2026-07-06_203903_A (3).JPG']);
  });
});

describe('zipPhotos', () => {
  const items = (n: number): ZipItem[] => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, name: `p${i}.JPG`, time: i ? '2026-07-06 20:39:03' : '' }));
  const bytesOf = (k: string) => new TextEncoder().encode(`photo ${k} `.repeat(20));

  /** Runs it with files that `fails` can refuse; what it saved comes back by .zip name. */
  async function run(list: ZipItem[], { fails = (_: string): boolean => false, gone = (_: string): boolean => false, limits = {} } = {}) {
    const saved: [string, Blob][] = [];
    const done: number[] = [];
    let now = 0;
    let most = 0;
    let reads = 0;
    const read = async (k: string) => {
      reads++;
      most = Math.max(most, ++now);
      // Later ones land first.
      await new Promise((r) => setTimeout(r, 5 - (Number(k.slice(1)) % 4)));
      now--;
      if (fails(k)) throw new Error('GET 503');
      return gone(k) ? null : bytesOf(k);
    };
    const result = await zipPhotos(list, 'liz-photos', { read, save: (name, zip) => void saved.push([name, zip]) }, new AbortController().signal, (n) => done.push(n), limits);
    expect(result.zips).toBe(saved.length);
    const zips: Record<string, Record<string, Uint8Array>> = {};
    for (const [name, zip] of saved) zips[name] = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    return { zips, failed: result.failed, done, most, reads };
  }

  it('saves every photo, whole and in order, a few fetched at a time', async () => {
    const { zips, failed, done, most } = await run(items(9));
    expect(Object.keys(zips)).toEqual(['liz-photos.zip']);
    expect(Object.keys(zips['liz-photos.zip'])).toEqual(items(9).map((i) => i.name));
    expect(zips['liz-photos.zip']['p7.JPG']).toEqual(bytesOf('k7'));
    expect(failed).toEqual([]);
    expect(done).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(most).toBe(4);
  });

  it('goes on in another .zip once one is full', async () => {
    for (const limits of [{ bytes: bytesOf('k0').length * 2 }, { files: 2 }]) {
      const { zips } = await run(items(5), { limits });
      expect(Object.entries(zips).map(([n, z]) => [n, Object.keys(z)])).toEqual([
        ['liz-photos-1.zip', ['p0.JPG', 'p1.JPG']],
        ['liz-photos-2.zip', ['p2.JPG', 'p3.JPG']],
        ['liz-photos-3.zip', ['p4.JPG']],
      ]);
    }
  });

  it('saves the rest when some cannot be fetched, and says which', async () => {
    const { zips, failed } = await run(items(5), { fails: (k) => k === 'k1' || k === 'k4' });
    expect(Object.keys(zips['liz-photos.zip'])).toEqual(['p0.JPG', 'p2.JPG', 'p3.JPG']);
    expect(failed.map((i) => i.key)).toEqual(['k1', 'k4']);
  });

  it('gives up once many in a row fail, keeping what it has', async () => {
    const { zips, failed, reads } = await run(items(200), { fails: (k) => k !== 'k0' });
    expect(Object.keys(zips['liz-photos.zip'])).toEqual(['p0.JPG']);
    expect(failed).toHaveLength(199);
    expect(reads).toBeLessThan(GIVE_UP + 6);
  });

  it('goes on past any number of files that are not there', async () => {
    const { zips, failed } = await run(items(GIVE_UP + 5), { gone: (k) => Number(k.slice(1)) < GIVE_UP + 2 });
    expect(failed).toHaveLength(GIVE_UP + 2);
    expect(Object.keys(zips['liz-photos.zip'])).toHaveLength(3);
  });

  it('saves nothing once cancelled', async () => {
    const stop = new AbortController();
    const saved: string[] = [];
    const io = { read: async () => bytesOf('k'), save: (n: string) => void saved.push(n) };
    await expect(zipPhotos(items(20), 'x', io, stop.signal, (n) => n === 3 && stop.abort())).rejects.toThrow();
    expect(saved).toEqual([]);
  });
});
