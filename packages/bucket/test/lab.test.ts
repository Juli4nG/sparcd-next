import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  helperObservations, humanPhotos, labTagsKey, parseTable, readLab, saveLabTags, serializeTable, signIn, tagRows, withHelperTags,
  type HelperTags, type Media, type Observation, type Session, type Species, type Tag,
} from '../src';
import { fakeS3 } from './fakeS3';

const id = 'juniper-draw_2026-11-17';
const photo = (c: string, deploymentID = id): Media => ({
  mediaID: c.repeat(64), deploymentID, timestamp: '2026-11-02T06:00:00-07:00', filePath: `Media/${c.repeat(64)}/IMG.JPG`, filePublic: 'true', fileMediatype: 'image/jpeg',
});
const [a, b] = [photo('a'), photo('b')];
const LAB: Species[] = ['Lynx rufus', 'Canis latrans'].map((scientificName) => ({ name: scientificName, scientificName, speciesIconURL: '', keyBinding: null, observationType: 'animal' }));
const animal = (scientificName: string, count = 1): Tag => ({ observationType: 'animal', scientificName, count });
const HUMAN: Tag = { observationType: 'human', scientificName: 'Homo sapiens', count: 1 };
const at = (minute: number) => `2026-11-19T09:${String(minute).padStart(2, '0')}:00-07:00`;
const rows = (m: Media, code: string, timestamp: string, ...tags: Tag[]) => tagRows(m, tags, code, { timestamp });
const seen = (o: Observation[]) => o.map((r) => [r.mediaID[0], r.scientificName || r.observationType, r.classifiedBy]);

let s3: ReturnType<typeof fakeS3>;
let ana: Session;
beforeEach(async () => {
  s3 = fakeS3();
  vi.stubGlobal('fetch', s3.fetch);
  ana = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
});
afterEach(() => vi.unstubAllGlobals());

const put = (code: string, list: Observation[], deploymentID = id) => ana.bucket.putText(labTagsKey(deploymentID, code), serializeTable('observations', list));

describe('helperObservations', () => {
  it("rebuilds each row from the owner's photo, keeping only type, species, count and time", async () => {
    const [row] = rows(a, 'mallory', at(5), animal('lynx RUFUS ', 2));
    await put('ben', [{ ...row, eventID: 'x', eventStart: '1999-01-01T00:00:00Z', observationLevel: 'event', classificationMethod: 'machine', behavior: 'hidden', observationID: 'junk-7', observationComments: 'x' }]);
    expect(await helperObservations(ana.bucket, [a, b], LAB, [])).toEqual([{ code: 'ben', observations: rows(a, 'ben', at(5), animal('Lynx rufus', 2)) }]);
  });

  it('keeps only rows on photos of the upload the file is for, and blanks a time that is none', async () => {
    const other = photo('c', 'owl-canyon_2026-11-18');
    const elsewhere = { ...rows(b, 'ben', at(1), animal('Canis latrans'))[0], deploymentID: other.deploymentID };
    await put('ben', [...rows(a, 'ben', 'soon', animal('Lynx rufus')), elsewhere, ...rows(other, 'ben', at(1), animal('Lynx rufus'))]);
    const found = await helperObservations(ana.bucket, [a, b, other], LAB, []);
    expect(found.map((h) => h.observations.map((o) => [o.mediaID[0], o.classificationTimestamp]))).toEqual([[['a', '']]]);
  });

  // Admin says "Photos already tagged as Bobcat keep that tag" and "keep the old name".
  it.each([
    ['removed', LAB.slice(1)],
    ['given another scientific name', [{ ...LAB[0], scientificName: 'Lynx rufus baileyi' }, LAB[1]]],
    ['given another type', [{ ...LAB[0], observationType: 'unknown' as const }, LAB[1]]],
  ])("keeps lab tags of a species since %s in Admin, which the owner never tagged", async (_, list) => {
    await put('ben', rows(a, 'ben', at(5), animal(' Lynx rufus '), animal('canis LATRANS')));
    const [ben] = await helperObservations(ana.bucket, [a, b], list, []);
    expect(seen(ben.observations)).toEqual([['a', 'Lynx rufus', 'ben'], ['a', 'Canis latrans', 'ben']]);
  });

  it('skips files it cannot use', async () => {
    await ana.bucket.putText(labTagsKey(id, 'dan'), 'observationID,mediaID\n"unclosed');
    await put('eve', Array.from({ length: 41 }, () => rows(a, 'eve', at(1), animal('Lynx rufus'))[0]));
    await ana.bucket.putText(`tags/${id}/notes.txt`, 'x');
    await put('ben', rows(a, 'ben', at(1), animal('Lynx rufus')));
    expect((await helperObservations(ana.bucket, [a, b], LAB, [])).map((h) => h.code)).toEqual(['ben']);
  });

  it("reads the reader's own file however few of its photos they may still see", async () => {
    const many = Array.from({ length: 45 }, () => rows(b, 'ben', at(1), animal('Lynx rufus'))[0]);
    for (const code of ['ben', 'cal']) await put(code, [...rows(a, code, at(1), animal('Lynx rufus')), ...many]);
    const helpers = await helperObservations(ana.bucket, [a], LAB, [], undefined, false, 'ben');
    expect(helpers.map((h) => [h.code, seen(h.observations)])).toEqual([['ben', [['a', 'Lynx rufus', 'ben']]]]);
  });

  it("puts one helper's share and lab tags together, the newer set per photo, and reads one upload alone", async () => {
    const share = 'k'.repeat(26);
    await ana.bucket.putText('shares.json', JSON.stringify({ shares: [{ id: share, deploymentIDs: [id] }] }));
    const shared = [...rows(a, 'ben', at(9), animal('Canis latrans')), ...rows(b, 'ben', at(1), animal('Canis latrans'))].map((o) => ({ ...o, deploymentID: `${share}-1` }));
    await ana.bucket.putText(`shared/${share}/tags/ben.csv`, serializeTable('observations', shared));
    await put('ben', [...rows(a, 'ben', at(5), animal('Lynx rufus')), ...rows(b, 'ben', at(5), animal('Lynx rufus'))]);
    const [ben] = await helperObservations(ana.bucket, [a, b], LAB, [], id);
    expect(seen(ben.observations)).toEqual([['a', 'Canis latrans', 'ben'], ['b', 'Lynx rufus', 'ben']]);
    expect(await helperObservations(ana.bucket, [a, b], LAB, [], 'pine-flat_2026-11-19')).toEqual([]);
  });

  it("skips one helper's file the gate refuses, keeping the owner's rows and the other helpers' tags", async () => {
    await put('ben', rows(a, 'ben', at(1), animal('Lynx rufus')));
    await put('dan', rows(b, 'dan', at(1), animal('Canis latrans')));
    await put('eve', rows(b, 'eve', at(2), animal('Canis latrans')));
    const fetch = s3.fetch;
    vi.stubGlobal('fetch', async (r: Request) => (new URL(r.url).pathname.endsWith('/dan.csv') ? new Response('<Error/>', { status: 403 }) : fetch(r)));
    const own = rows(b, 'ana', at(3), animal('Lynx rufus'));
    const helpers = await helperObservations(ana.bucket, [a, b], LAB, own);
    expect(helpers.map((h) => h.code)).toEqual(['ben', 'eve']);
    expect(seen(withHelperTags({ deployments: [], media: [a, b], observations: own }, helpers))).toEqual([
      ['b', 'Lynx rufus', 'ana'],
      ['a', 'Lynx rufus', 'ben'],
    ]);
    vi.stubGlobal('fetch', async (r: Request) => (new URL(r.url).pathname.endsWith('/dan.csv') ? new Response('', { status: 401 }) : fetch(r)));
    await expect(helperObservations(ana.bucket, [a, b], LAB, own)).rejects.toMatchObject({ status: 401 });
  });

  it('keeps a count over 999, which the + key could reach before 2026-12-22', async () => {
    await put('ben', rows(a, 'ben', at(1), animal('Lynx rufus', 1000)));
    const [ben] = await helperObservations(ana.bucket, [a], LAB, []);
    expect(ben?.observations.map((o) => o.count)).toEqual(['1000']);
  });

  it("counts only the lab tags where someone else's shares are refused", async () => {
    await put('ben', rows(a, 'ben', at(1), animal('Lynx rufus')));
    const fetch = s3.fetch;
    vi.stubGlobal('fetch', async (r: Request) => (/shares\.json|shared/.test(r.url) ? new Response('no', { status: 403 }) : fetch(r)));
    expect((await helperObservations(ana.bucket, [a, b], LAB, [])).map((h) => h.code)).toEqual(['ben']);
  });
});

describe('withHelperTags', () => {
  const helper = (code: string, ...observations: Observation[][]): HelperTags => ({ code, observations: observations.flat() });
  const merged = (own: Observation[], ...helpers: HelperTags[]) => seen(withHelperTags({ deployments: [], media: [a, b], observations: own }, helpers));

  it("lets the owner's rows win, then takes the whole set of whoever tagged last", () => {
    const ben = helper('ben', rows(a, 'ben', at(9), animal('Lynx rufus')), rows(b, 'ben', at(9), animal('Lynx rufus'), HUMAN));
    const cal = helper('cal', rows(b, 'cal', at(5), animal('Canis latrans')));
    expect(merged(rows(a, 'ana', at(1), animal('Canis latrans')), ben, cal)).toEqual([
      ['a', 'Canis latrans', 'ana'],
      ['b', 'Lynx rufus', 'ben'],
      ['b', 'Homo sapiens', 'ben'],
    ]);
  });

  it('counts a future time as the oldest, and breaks ties by code', () => {
    const ben = helper('ben', rows(a, 'ben', '2999-01-01T00:00:00-07:00', animal('Lynx rufus')), rows(b, 'ben', at(5), animal('Lynx rufus')));
    const cal = helper('cal', rows(a, 'cal', at(1), animal('Canis latrans')), rows(b, 'cal', at(5), animal('Canis latrans')));
    expect(merged([], cal, ben)).toEqual(expect.arrayContaining([['a', 'Canis latrans', 'cal'], ['b', 'Lynx rufus', 'ben']]));
    expect(merged([], cal, ben)).toHaveLength(2);
  });

  it('humanPhotos counts every set, whoever wins', () => {
    expect(humanPhotos(rows(a, 'ana', at(1), animal('Lynx rufus')), rows(b, 'ben', at(1), HUMAN))).toEqual(new Set([b.mediaID]));
  });
});

describe('saveLabTags', () => {
  const stored = () => seen(parseTable('observations', s3.text(`sparcd-next-ana/${labTagsKey(id, 'ben')}`)));
  const puts = () => s3.requests.filter((r) => r.method === 'PUT').map((r) => [r.headers.get('if-none-match'), !!r.headers.get('if-match')]);

  it('creates the file, then replaces only the saved photos', async () => {
    await saveLabTags(ana.bucket, id, 'ben', [a.mediaID, b.mediaID], [...rows(a, 'ben', at(1), animal('Lynx rufus')), ...rows(b, 'ben', at(1), animal('Lynx rufus'))]);
    await saveLabTags(ana.bucket, id, 'ben', [b.mediaID], rows(b, 'ben', at(2), animal('Canis latrans')));
    expect(stored()).toEqual([['a', 'Lynx rufus', 'ben'], ['b', 'Canis latrans', 'ben']]);
    expect(puts()).toEqual([['*', false], [null, true]]);
  });

  it('reads the file again and reapplies its photos when another computer saved first', async () => {
    const put = s3.fetch;
    let raced = false;
    vi.stubGlobal('fetch', async (r: Request) => {
      if (r.method === 'PUT' && !raced) {
        raced = true;
        s3.objects.set(`sparcd-next-ana/${labTagsKey(id, 'ben')}`, { body: new TextEncoder().encode(serializeTable('observations', rows(a, 'ben', at(1), animal('Lynx rufus')))), contentType: '' });
      }
      return put(r);
    });
    await saveLabTags(ana.bucket, id, 'ben', [b.mediaID], rows(b, 'ben', at(2), animal('Canis latrans')));
    expect(stored()).toEqual([['a', 'Lynx rufus', 'ben'], ['b', 'Canis latrans', 'ben']]);
  });

  it('fails when the file keeps changing, or is refused', async () => {
    const put = s3.fetch;
    vi.stubGlobal('fetch', async (r: Request) => (r.method === 'PUT' ? new Response('', { status: 412 }) : put(r)));
    await expect(saveLabTags(ana.bucket, id, 'ben', [a.mediaID], [])).rejects.toMatchObject({ status: 412 });
    vi.stubGlobal('fetch', async (r: Request) => (r.method === 'PUT' ? new Response('', { status: 403 }) : put(r)));
    await expect(saveLabTags(ana.bucket, id, 'ben', [a.mediaID], [])).rejects.toMatchObject({ status: 403 });
  });
});

it('getCached downloads and parses an object again only when it changed', async () => {
  const parse = vi.fn((text: string) => ({ text }));
  expect(await ana.bucket.getCached('media.csv', parse)).toBeNull();
  await ana.bucket.putText('media.csv', 'one');
  const one = await ana.bucket.getCached('media.csv', parse);
  expect(await ana.bucket.other('sparcd-next-ana').getCached('media.csv', parse)).toBe(one);
  expect(parse).toHaveBeenCalledTimes(1);
  await ana.bucket.putText('media.csv', 'two');
  expect(await ana.bucket.getCached('media.csv', parse)).toEqual({ text: 'two' });
});

it("sends storage's own ETag, without the suffix Caddy adds to a compressed answer", async () => {
  const { fetch } = s3;
  vi.stubGlobal('fetch', async (r: Request) => {
    const res = await fetch(r);
    const etag = res.headers.get('etag');
    if (etag && res.ok) res.headers.set('etag', etag.replace(/"$/, '-zstd"'));
    return res;
  });
  await ana.bucket.putText('media.csv', 'one');
  const one = await ana.bucket.getCached('media.csv', (text) => ({ text }));
  expect(await ana.bucket.getCached('media.csv', (text) => ({ text }))).toBe(one);
  const { etag } = (await ana.bucket.getTagged('media.csv'))!;
  expect(await ana.bucket.putTextIf('media.csv', 'two', etag)).toBe(true);
  expect(await ana.bucket.putTextIf('media.csv', 'three', etag)).toBe(false);
});

it('readLab is empty without lab tagging', async () => {
  const session = { ...ana, gate: async () => new Response(null, { status: 404 }) };
  expect(await readLab(session)).toEqual({ tagging: false, people: [] });
});
