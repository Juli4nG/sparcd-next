import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Bucket, createShare, parseTable, readPackage, savePackage, signIn, type Deployment, type Lab, type Media, type Session } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { saveTags } from '../src/data/card';
import { readHelpers } from '../src/data/helpers';
import { LinkGone, dropKey, linkEnded, linkEnds, liveLinks, loadShareCard, sharedSummaries } from '../src/data/share';
import { NOTHING, type PhotoTag } from '../src/data/tags';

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
    const card = await loadShareCard(ben, await createShare(ana.bucket, id, about), endpoint);
    await saveTags(ben, { personName: 'Ben', lab }, card, [a.mediaID], () => [deer], at);
    await saveTags(ben, { personName: 'Ben', lab }, card, [b.mediaID], () => [NOTHING], at);

    const key = `sparcd-next-ana/${dropKey(card.share.id, 'ben')}`;
    await vi.waitFor(() => expect(parseTable('observations', s3.text(key)).map((o) => o.mediaID)).toEqual([a.mediaID, b.mediaID]));
    expect(parseTable('observations', s3.text(key)).every((o) => o.deploymentID === card.deployment.deploymentID && o.classifiedBy === 'ben')).toBe(true);
    expect(s3.objects.get(key)!.contentType).toBe('text/csv; charset=utf-8');

    const own = await readPackage(ben.bucket);
    expect(own.observations.map((o) => o.mediaID)).toEqual([a.mediaID, b.mediaID]);
    expect(sharedSummaries(own)).toMatchObject([{ deployment: { deploymentID: card.deployment.deploymentID }, tagged: 2 }]);

    const helpers = await readHelpers(ana.bucket, [a, b], id);
    expect(helpers.get(id)).toEqual([
      { code: 'ben', tags: new Map([[a.mediaID, [{ ...deer, by: 'ben' }]], [b.mediaID, [{ ...NOTHING, by: 'ben' }]]]) },
    ]);
  });

  it("a drop box that refuses never fails the helper's own save", async () => {
    const card = await loadShareCard(ben, await createShare(ana.bucket, id, about), endpoint);
    const put = Bucket.prototype.putText;
    const refused = vi.fn();
    vi.spyOn(Bucket.prototype, 'putText').mockImplementation(function (this: Bucket, key: string, text: string) {
      if (!key.includes('/tags/')) return put.call(this, key, text);
      refused();
      return Promise.reject(new Error('403'));
    });
    await saveTags(ben, { personName: 'Ben', lab }, card, [a.mediaID], () => [NOTHING], at);
    await vi.waitFor(() => expect(refused).toHaveBeenCalled());
    expect((await readPackage(ben.bucket)).observations.find((o) => o.mediaID === a.mediaID)?.observationType).toBe('blank');
  });
});
