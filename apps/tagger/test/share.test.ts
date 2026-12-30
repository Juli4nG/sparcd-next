import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Bucket,
  S3Error,
  createShare,
  labTagsKey,
  parseTable,
  readPackage,
  readShares,
  savePackage,
  serializeTable,
  signIn,
  tagRows,
  type Deployment,
  type Lab,
  type Media,
  type PackageRows,
  type Session,
} from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
// @ts-expect-error the gate is plain JavaScript
import { dropTooLarge } from '../../gate/dropbox.mjs';
import { saveTags } from '../src/data/card';
import { readHelpers } from '../src/data/helpers';
import { LinkGone, NothingToTag, dropKey, linkEnded, linkEnds, liveLinks, loadShareCard, rememberLink, shareState, sharedSummaries } from '../src/data/share';
import { NOTHING, type PhotoTag } from '../src/data/tags';
import { ShareButton } from '../src/tag/Share';

const lab: Lab = { title: 'Example Lab', timeZone: 'America/Phoenix', shareLicenses: [] };
const about = { personName: 'Ana', lab };
const endpoint = 'https://server.example.org';
const s3 = fakeS3();
const id = 'juniper-draw_2026-11-17';
const deployment: Deployment = {
  deploymentID: id, locationID: 'juniper-draw', locationName: 'Juniper Draw', latitude: '12.34', longitude: '-98.76', deploymentGroups: 'area:East Range',
  deploymentStart: '2026-11-02T06:00:00-07:00', deploymentEnd: '2026-11-17T07:00:00-07:00',
};
const photo = (c: string): Media => ({
  mediaID: c.repeat(64), deploymentID: id, timestamp: '2026-11-02T06:00:00-07:00', filePath: `Media/${c.repeat(64)}/IMG.JPG`, filePublic: 'true', fileMediatype: 'image/jpeg',
});
const [a, b] = [photo('a'), photo('b')];
const deer: PhotoTag = { key: 'Odocoileus hemionus', observationType: 'animal', scientificName: 'Odocoileus hemionus', count: 2 };
const at = () => '2026-11-19T09:00:00-07:00';
const DAY = 86_400_000;
let ana: Session;
let ben: Session;

beforeAll(async () => {
  vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) => s3.fetch(new Request(input, init)));
  vi.stubGlobal('location', { origin: 'https://server.example.org' });
  ana = await signIn({ gate: true, endpoint, region: 'us-east-1' }, 'ana', 'pw');
  ben = { ...ana, name: 'Ben', code: 'ben', bucket: ana.bucket.other('sparcd-next-ben') };
  await savePackage(ana.bucket, { deployments: () => [deployment], media: () => [a, b] }, about);
});
afterAll(() => vi.unstubAllGlobals());
afterEach(() => vi.restoreAllMocks());

/** Rewrites one table of a share package, as its owner could. */
async function tamper<T extends 'deployments' | 'media'>(url: string, table: T, change: (rows: PackageRows[T]) => PackageRows[T]) {
  const key = new URL(url).pathname.replace('/sparcd-next-ana/', '').replace('datapackage.json', `${table}.csv`);
  await ana.bucket.putText(key, serializeTable(table, change(parseTable(table, (await ana.bucket.getText(key))!))));
}
const helper = (code: string): Session => ({ ...ana, name: code, code, bucket: ana.bucket.other(`sparcd-next-${code}`) });

describe('the Share button', () => {
  it('is offered to someone who may make links, and to no one else', () => {
    const button = (canShare: boolean) => renderToStaticMarkup(createElement(ShareButton, { session: { ...ana, canShare }, about, deployment }));
    expect(button(true)).toMatch(/<button[^>]*>Share<\/button>/);
    expect(button(false)).toBe('');
  });
});

describe('a share link', () => {
  it('opens as the shared upload, with who shared it and when the link ends', async () => {
    const url = await createShare(ana.bucket, id, about);
    const card = await loadShareCard(ben, url, endpoint);
    expect(card).toMatchObject({ own: false, photos: [{ mediaID: a.mediaID }, { mediaID: b.mediaID }], share: { bucket: 'sparcd-next-ana', by: 'Ana' } });
    expect(card.share.ends).toBe(linkEnds(url));
    expect(card.share.ends - Date.now()).toBeGreaterThan(6.9 * DAY);
  });

  it('refuses links or resources outside its origin and folder', async () => {
    const url = await createShare(ana.bucket, id, about);
    await expect(loadShareCard(ben, url.replace(endpoint, 'https://another.example.org'), endpoint)).rejects.toBeInstanceOf(LinkGone);
    await expect(loadShareCard(ben, url.replace('/shared/', '/private/'), endpoint)).rejects.toBeInstanceOf(LinkGone);
    const key = new URL(url).pathname.replace('/sparcd-next-ana/', '');
    await ana.bucket.putText(key, (await ana.bucket.getText(key))!.replaceAll('/sparcd-next-ana/shared/', '/sparcd-next-olive/shared/'));
    await expect(loadShareCard(ben, url, endpoint)).rejects.toBeInstanceOf(LinkGone);
  });

  it('leaves out a photo a helper tagged Human, in the lab or through an earlier link', async () => {
    const human = (deploymentID: string, m: Media) =>
      serializeTable('observations', tagRows({ ...m, deploymentID }, [{ observationType: 'human', scientificName: 'Homo sapiens', count: 1 }], 'ben'));
    const seen = async () => (await loadShareCard(helper('cat'), await createShare(ana.bucket, id, about), endpoint)).photos.map((m) => m.mediaID);
    await ana.bucket.putText(labTagsKey(id, 'ben'), human(id, a));
    expect(await seen()).toEqual([b.mediaID]);
    await ana.bucket.putText(labTagsKey(id, 'ben'), serializeTable('observations', []));
    const [first] = await readShares(ana.bucket);
    await ana.bucket.putText(dropKey(first.id, 'ben'), human(`${first.id}-1`, b));
    expect(await seen()).toEqual([a.mediaID]);
    for (const key of [labTagsKey(id, 'ben'), dropKey(first.id, 'ben')]) s3.objects.delete(`sparcd-next-ana/${key}`);
  });

  it("refuses the owner's own link", async () => {
    const url = await createShare(ana.bucket, id, about);
    await expect(loadShareCard(ana, url, endpoint)).rejects.toThrow(new NothingToTag('This link is to your own photos.'));
  });

  it('refuses a package that is not one upload numbered and grouped for this share', async () => {
    for (const change of [
      (d: Deployment[]) => [...d, { ...d[0], deploymentID: 'second_2026-11-17' }],
      (d: Deployment[]) => d.map((x) => ({ ...x, deploymentID: id })),
      (d: Deployment[]) => d.map((x) => ({ ...x, deploymentID: `${x.deploymentID.slice(0, -2)}-2` })),
      (d: Deployment[]) => d.map((x) => ({ ...x, deploymentGroups: x.deploymentGroups!.replace(/share:[a-z2-7]+/, `share:${'z'.repeat(26)}`) })),
      (d: Deployment[]) => d.map((x) => ({ ...x, deploymentGroups: x.deploymentGroups!.replace(/share:([a-z2-7]+)/, 'share:$1x') })),
      (d: Deployment[]) => d.map((x) => ({ ...x, deploymentEnd: 'next Tuesday' })),
      (d: Deployment[]) => d.map((x) => ({ ...x, deploymentStart: '2026-11-02' })),
      (d: Deployment[]) => d.map((x) => ({ ...x, latitude: '91' })),
      (d: Deployment[]) => d.map((x) => ({ ...x, longitude: 'west' })),
      (d: Deployment[]) => d.map((x) => ({ ...x, coordinateUncertainty: 'about 8 km' })),
      () => [],
    ]) {
      const url = await createShare(ana.bucket, id, about);
      await tamper(url, 'deployments', change);
      await expect(loadShareCard(ben, url, endpoint)).rejects.toBeInstanceOf(LinkGone);
    }
  });

  it('drops media rows the share could not hold, and rebuilds the rest from the fields a package needs', async () => {
    const url = await createShare(ana.bucket, id, about);
    const shareId = new URL(url).pathname.split('/')[3];
    await tamper(url, 'media', (rows) => {
      const [ra, rb] = rows;
      return [
        { ...ra, fileName: 'IMG_0001.JPG', favorite: 'yes', exifData: '{', captureMethod: 'anything', mediaComments: 'hi' },
        { ...rb, deploymentID: 'ben-site_2026-11-20' },
        { ...rb, mediaID: rb.mediaID.toUpperCase() },
        { ...rb, filePublic: 'false' },
        { ...rb, fileMediatype: 'text/html' },
      ];
    });
    const card = await loadShareCard(ben, url, endpoint);
    expect(card.photos).toEqual([
      { mediaID: a.mediaID, deploymentID: `${shareId}-1`, timestamp: a.timestamp, filePath: expect.stringContaining(`/Media/${a.mediaID}/view.jpg?`), filePublic: 'true', fileMediatype: 'image/jpeg', fileName: 'IMG_0001.JPG' },
    ]);
  });

  it('ends when its signature does', () => {
    const link = 'https://x/s/datapackage.json?X-Amz-Date=20261119T160000Z&X-Amz-Expires=604800&X-Amz-Signature=0';
    expect(linkEnded(link, Date.parse('2026-11-26T15:59:59Z'))).toBe(false);
    expect(linkEnded(link, Date.parse('2026-11-26T16:00:01Z'))).toBe(true);
    expect(linkEnded('https://x/s/datapackage.json', 0)).toBe(true);
  });
});

describe("the owner's links", () => {
  it('lists the live ones for the upload, newest first, each signed to end with its share', async () => {
    await createShare(ana.bucket, id, about, Date.now() - 8 * DAY);
    const before = await liveLinks(ana.bucket, id);
    await createShare(ana.bucket, id, about);
    const links = await liveLinks(ana.bucket, id);
    expect(links).toHaveLength(before.length + 1);
    expect(links.slice(1)).toEqual(before.map((l) => ({ ...l, link: expect.any(String) })));
    for (const l of links) {
      const signed = decodeURIComponent(l.link.replace('https://server.example.org/tag/#share=', ''));
      expect(signed).toContain(`/sparcd-next-ana/shared/${l.id}/datapackage.json?`);
      expect(Math.abs(linkEnds(signed) - l.ends)).toBeLessThan(2000);
    }
    expect(await liveLinks(ana.bucket, 'another_2026-11-17')).toEqual([]);
  });
});

describe('tags back to the owner', () => {
  it("a helper's save lands in their own package and, whole, in the owner's drop box", async () => {
    const url = await createShare(ana.bucket, id, about);
    const card = await loadShareCard(ben, url, endpoint);
    await saveTags(ben, { personName: 'Ben', lab }, card, [a.mediaID], () => [deer], at);
    await saveTags(ben, { personName: 'Ben', lab }, card, [b.mediaID], () => [NOTHING], at);

    const key = `sparcd-next-ana/${dropKey(card.share.id, 'ben')}`;
    await vi.waitFor(() => expect(parseTable('observations', s3.text(key)).map((o) => o.mediaID)).toEqual([a.mediaID, b.mediaID]));
    expect(parseTable('observations', s3.text(key)).every((o) => o.deploymentID === card.deployment.deploymentID && o.classifiedBy === 'ben')).toBe(true);
    expect(s3.objects.get(key)!.contentType).toBe('text/csv; charset=utf-8');

    const own = await readPackage(ben.bucket);
    expect(own.observations.map((o) => o.mediaID)).toEqual([a.mediaID, b.mediaID]);
    // Opened in another browser: who shared it comes from the photos' bucket, and there is no link or total.
    expect(sharedSummaries(own, 'ben')).toEqual([{ deployment: expect.objectContaining({ deploymentID: card.deployment.deploymentID }), tagged: 2, by: 'ana' }]);
    // Photos copied from this same share stay in it when the link is opened again.
    expect((await loadShareCard(ben, url, endpoint)).photos.map((m) => m.mediaID)).toEqual([a.mediaID, b.mediaID]);

    const helpers = await readHelpers(ana.bucket, [a, b], [{ name: 'Mule Deer', scientificName: deer.scientificName, speciesIconURL: '', keyBinding: null, observationType: 'animal' }], [], id);
    expect(helpers.get(id)).toEqual([
      { code: 'ben', tags: new Map([[a.mediaID, [{ ...deer, by: 'ben' }]], [b.mediaID, [{ ...NOTHING, by: 'ben' }]]]) },
    ]);
  });

  it('two tabs on one share leave the owner with both tags, whichever send started first', async () => {
    // One lock at a time across tabs, as the browser's Web Locks.
    const queues = new Map<string, Promise<unknown>>();
    vi.stubGlobal('navigator', {
      locks: {
        request: (name: string, job: () => Promise<unknown>) => {
          const turn = (queues.get(name) ?? Promise.resolve()).then(job, job);
          queues.set(name, turn);
          return turn;
        },
      },
    });
    const jo = helper('jo');
    const url = await createShare(ana.bucket, id, about);
    // Each tab is its own copy of the app.
    const tab = async () => {
      vi.resetModules();
      const [share, card] = [await import('../src/data/share'), await import('../src/data/card')];
      return { save: card.saveTags, card: await share.loadShareCard(jo, url, endpoint) };
    };
    const [one, two] = [await tab(), await tab()];
    const drop = `sparcd-next-ana/${dropKey(one.card.share.id, 'jo')}`;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let sends = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.method === 'PUT' && req.url.includes('/tags/jo.csv') && !sends++) await held;
      return s3.fetch(req);
    });
    await one.save(jo, about, one.card, [a.mediaID], () => [NOTHING], at);
    await two.save(jo, about, two.card, [b.mediaID], () => [NOTHING], at);
    await new Promise((r) => setTimeout(r, 100));
    release();
    await vi.waitFor(() => expect(sends).toBe(2));
    await vi.waitFor(() => expect(parseTable('observations', s3.text(drop)).map((o) => o.mediaID)).toEqual([a.mediaID, b.mediaID]));
    await new Promise((r) => setTimeout(r, 100));
    expect(parseTable('observations', s3.text(drop))).toHaveLength(2);
    vi.stubGlobal('navigator', undefined);
    vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) => s3.fetch(new Request(input, init)));
  });

  it("a drop box that refuses never fails the helper's own save", async () => {
    const dan = helper('dan');
    const card = await loadShareCard(dan, await createShare(ana.bucket, id, about), endpoint);
    const put = Bucket.prototype.putText;
    const refused = vi.fn();
    vi.spyOn(Bucket.prototype, 'putText').mockImplementation(function (this: Bucket, key: string, text: string) {
      if (!key.includes('/tags/')) return put.call(this, key, text);
      refused();
      return Promise.reject(new Error('403'));
    });
    await saveTags(dan, { personName: 'Dan', lab }, card, [a.mediaID], () => [NOTHING], at);
    await vi.waitFor(() => expect(refused).toHaveBeenCalled());
    expect((await readPackage(dan.bucket)).observations.find((o) => o.mediaID === a.mediaID)?.observationType).toBe('blank');
  });
});

it('Home shows a shared upload opened in this browser with who shared it and how many photos the link held', async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
  const gil = helper('gil');
  const url = await createShare(ana.bucket, id, about);
  const card = await loadShareCard(gil, url, endpoint);
  rememberLink(card.share.id, url, 'Ana', 'gil', card.photos.length);
  // Someone else signed in on this browser later and the link held one photo for them; Gil's total stays as it was.
  rememberLink(card.share.id, url, 'Ana', 'hal', 1);
  await saveTags(gil, { personName: 'Gil', lab }, card, [a.mediaID], () => [NOTHING], at);
  expect(sharedSummaries(await readPackage(gil.bucket), 'gil')).toEqual([
    { deployment: expect.objectContaining({ deploymentID: card.deployment.deploymentID }), tagged: 1, by: 'Ana', link: url, photos: 2 },
  ]);
  vi.stubGlobal('localStorage', undefined);
});

describe('a share that ends', () => {
  /** A new helper's card, with the drop box answering `refusal` to the first `times` tags files, after a first save. */
  async function refusedWith(code: string, refusal: Error, times = Infinity) {
    const person = helper(code);
    const card = await loadShareCard(person, await createShare(ana.bucket, id, about), endpoint);
    const put = Bucket.prototype.putText;
    const drops = vi.fn();
    vi.spyOn(Bucket.prototype, 'putText').mockImplementation(function (this: Bucket, key: string, text: string) {
      if (!key.includes('/tags/')) return put.call(this, key, text);
      drops();
      return drops.mock.calls.length > times ? put.call(this, key, text) : Promise.reject(refusal);
    });
    await saveTags(person, { personName: person.name, lab }, card, [a.mediaID], () => [NOTHING], at);
    await vi.waitFor(() => expect(drops).toHaveBeenCalled());
    return { person, card, drops };
  }

  const refusal = () => new S3Error(403, 'S3 403: no live share with that id');

  it("counts as ended once the drop box still refuses the helper's tags past the gate's 30 s cache, and the helper's own save stays", async () => {
    const { person, card, drops } = await refusedWith('eve', refusal());
    expect(shareState(card.share)).toBe('live');
    expect((await readPackage(person.bucket)).observations.find((o) => o.mediaID === a.mediaID)?.observationType).toBe('blank');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    await saveTags(person, { personName: person.name, lab }, card, [b.mediaID], () => [NOTHING], at);
    await vi.waitFor(() => expect(drops).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(shareState(card.share)).toBe('ended'));
  });

  it('keeps sending after a refusal, as for a share the gate has yet to see, and a later save reaches the owner', async () => {
    const { person, card, drops } = await refusedWith('gus', refusal(), 1);
    await saveTags(person, { personName: person.name, lab }, card, [b.mediaID], () => [NOTHING], at);
    await vi.waitFor(async () => {
      const helpers = (await readHelpers(ana.bucket, [a, b], [], [], id)).get(id)!;
      expect(helpers.find((h) => h.code === 'gus')?.tags.size).toBe(2);
    });
    expect(drops).toHaveBeenCalledTimes(2);
    expect(shareState(card.share)).toBe('live');
  });

  it('sends the tags once more after a refusal, with no other save, and once only', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { drops } = await refusedWith('ned', refusal(), 1);
      await vi.advanceTimersByTimeAsync(31_000);
      await vi.waitFor(async () => expect((await readHelpers(ana.bucket, [a, b], [], [], id)).get(id)!.find((h) => h.code === 'ned')?.tags.size).toBe(1));
      const never = await refusedWith('ola', new TypeError('Failed to fetch'));
      await vi.advanceTimersByTimeAsync(31_000);
      await vi.waitFor(() => expect(never.drops).toHaveBeenCalledTimes(2));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(never.drops).toHaveBeenCalledTimes(2);
      expect(drops).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("isn't over when the gate finds the helper's tags too big: it says so, until a later save gets through", async () => {
    // The gate's words now, and before it took 20 MiB from a share.
    for (const text of ['a tags file is at most 20 MiB', 'a tags file is at most 5 MiB for a share, 20 MiB for lab tagging']) {
      const { person, card, drops } = await refusedWith(`big${text.length}`, new S3Error(403, `S3 403: ${text}`), 1);
      await vi.waitFor(() => expect(shareState(card.share)).toBe('full'));
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
      await saveTags(person, { personName: person.name, lab }, card, [b.mediaID], () => [NOTHING], at);
      await vi.waitFor(() => expect(shareState(card.share)).toBe('live'));
      expect(drops).toHaveBeenCalledTimes(2);
      vi.restoreAllMocks();
    }
  });

  it("a helper's tags on a 20,000-photo share fit", () => {
    const rows = Array.from({ length: 20_000 }, (_, i) =>
      tagRows({ ...a, mediaID: i.toString(16).padStart(64, '0'), deploymentID: `${'k'.repeat(26)}-1` }, [{ observationType: 'animal', scientificName: 'Odocoileus hemionus', count: 1 }], 'ben'),
    ).flat();
    const length = new TextEncoder().encode(serializeTable('observations', rows)).length;
    expect(dropTooLarge({ code: 'ben' }, { method: 'PUT', bucket: 'sparcd-next-ana', key: dropKey('k'.repeat(26), 'ben'), length })).toBe(false);
  });

  it('stays live through a failed connection', async () => {
    const { card } = await refusedWith('fay', new TypeError('Failed to fetch'));
    expect(shareState(card.share)).toBe('live');
  });

  it('ends when its time is up', () => {
    const share = { id: 'z'.repeat(26), ends: Date.parse('2026-11-26T09:00:00Z') };
    expect(shareState(share, share.ends - 1)).toBe('live');
    expect(shareState(share, share.ends)).toBe('ended');
  });
});

describe("the person's own photos", () => {
  it("doesn't touch their tags on a photo they uploaded while the link was open, and says those weren't saved", async () => {
    const ivy = helper('ivy');
    const card = await loadShareCard(ivy, await createShare(ana.bucket, id, about), endpoint);
    const own: Media = { ...a, deploymentID: 'ivy-site_2026-11-20', filePublic: 'false' };
    const mine = tagRows(own, [{ observationType: 'human', scientificName: 'Homo sapiens', count: 1 }], 'ivy');
    const about2 = { personName: 'Ivy', lab };
    await savePackage(ivy.bucket, { deployments: () => [{ ...deployment, deploymentID: own.deploymentID, deploymentGroups: '' }], media: () => [own], observations: () => mine }, about2);
    const before = await readPackage(ivy.bucket);
    expect(await saveTags(ivy, about2, card, [a.mediaID], () => [NOTHING], at)).toEqual([a.mediaID]);
    expect(await readPackage(ivy.bucket)).toEqual(before);
    expect(await saveTags(ivy, about2, card, [a.mediaID, b.mediaID], () => [NOTHING], at)).toEqual([a.mediaID]);
    const after = await readPackage(ivy.bucket);
    const byId = <T extends { mediaID: string }>(list: T[]) => list.sort((x, y) => (x.mediaID < y.mediaID ? -1 : 1));
    expect(byId(after.media).map((m) => [m.mediaID, m.deploymentID, m.filePublic])).toEqual([[a.mediaID, own.deploymentID, 'false'], [b.mediaID, card.deployment.deploymentID, 'true']]);
    expect(byId(after.observations).map((o) => [o.mediaID, o.observationType])).toEqual([[a.mediaID, 'human'], [b.mediaID, 'blank']]);
  });

  it("leaves out photos already in the person's own uploads, and says so when none are left", async () => {
    const cat = helper('cat');
    const own: Media = { ...a, deploymentID: 'cat-site_2026-11-20', filePublic: 'true' };
    const ownDeployment = { ...deployment, deploymentID: own.deploymentID, deploymentGroups: '' };
    const coyote = tagRows(own, [{ observationType: 'animal', scientificName: 'Canis latrans', count: 1 }], 'cat');
    await savePackage(cat.bucket, { deployments: () => [ownDeployment], media: () => [own], observations: () => coyote }, { personName: 'Cat', lab });
    const card = await loadShareCard(cat, await createShare(ana.bucket, id, about), endpoint);
    expect(card.photos.map((m) => m.mediaID)).toEqual([b.mediaID]);

    const human: PhotoTag = { key: 'Homo sapiens', observationType: 'human', scientificName: 'Homo sapiens', count: 1 };
    await saveTags(cat, { personName: 'Cat', lab }, card, [b.mediaID], () => [human], at);
    const after = await readPackage(cat.bucket);
    expect(after.media.find((m) => m.mediaID === a.mediaID)).toEqual(expect.objectContaining({ deploymentID: own.deploymentID, filePublic: 'true' }));
    expect(after.observations.filter((o) => o.mediaID === a.mediaID)).toMatchObject(coyote);

    await savePackage(cat.bucket, { media: (m) => [...m, { ...b, deploymentID: own.deploymentID }] }, { personName: 'Cat', lab });
    await expect(loadShareCard(cat, await createShare(ana.bucket, id, about), endpoint)).rejects.toThrow(
      new NothingToTag('These photos are already in your uploads.'),
    );
  });
});
