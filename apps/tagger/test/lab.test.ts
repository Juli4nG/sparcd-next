import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  labTagsKey, parseTable, readPackage, savePackage, serializeTable, signIn, tagRows,
  type Deployment, type HelperTags, type Lab, type LabMember, type Media, type Observation, type PackageRows, type Session, type Species, type Tag,
} from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { saveTags } from '../src/data/card';
import { keepShown, labUploads, loadLabCard, readLabCards, readQueue } from '../src/data/lab';
import { queueOf, type Filters } from '../src/queue';
import { tagsFromRows, type PhotoTag } from '../src/data/tags';

const lab: Lab = { title: 'Example Lab', timeZone: 'America/Phoenix', shareLicenses: [] };
const JUNIPER = 'juniper-draw_2026-11-17';
const OWL = 'owl-canyon_2026-11-19';
const deployment = (deploymentID: string, groups = ''): Deployment => ({
  deploymentID, locationID: deploymentID.split('_')[0], latitude: '12.3', longitude: '-98.8', deploymentGroups: groups,
  deploymentStart: '2026-11-02T06:00:00-07:00', deploymentEnd: `${deploymentID.slice(-10)}T07:00:00-07:00`,
});
const photo = (c: string, deploymentID = JUNIPER, extra: Partial<Media> = {}): Media => ({
  mediaID: c.repeat(64), deploymentID, timestamp: '2026-11-02T06:00:00-07:00', filePath: `Media/${c.repeat(64)}/IMG.JPG`, filePublic: 'true', fileMediatype: 'image/jpeg', ...extra,
});
const animal: Tag = { observationType: 'animal', scientificName: 'Lynx rufus', count: 1 };
const human: Tag = { observationType: 'human', scientificName: 'Homo sapiens', count: 1 };
const rows = (m: Media, code: string, ...tags: Tag[]) => tagRows(m, tags, code, { timestamp: '2026-11-19T09:00:00-07:00' });
const SPECIES: Species[] = [{ name: 'Bobcat', scientificName: 'Lynx rufus', speciesIconURL: '', keyBinding: null, observationType: 'animal' }];
const bobcat: PhotoTag = { key: 'Lynx rufus', observationType: 'animal', scientificName: 'Lynx rufus', count: 1 };
const [a, b, c, d, f] = ['a', 'b', 'c', 'd', 'f'].map((x) => photo(x));
const shown = (pkg: PackageRows, helpers: HelperTags[], unsaved?: Set<string>) =>
  labUploads(pkg, helpers, 'ben', unsaved).map((u) => [u.deployment.deploymentID, u.photos.map((m) => m.mediaID[0]).join('')]);

describe('labUploads', () => {
  const helper = (code: string, ...observations: Observation[][]): HelperTags => ({ code, observations: observations.flat() });

  it('offers photos nobody else has tagged, and keeps those this person tagged', () => {
    const pkg = { deployments: [deployment(JUNIPER)], media: [a, b, c, d], observations: [...rows(a, 'ana', animal), ...rows(d, 'ana', animal)] };
    // a: the owner's. b: another helper's. c: free. d: tagged here, then adopted by the owner.
    expect(shown(pkg, [helper('ben', rows(d, 'ben', animal)), helper('cal', rows(b, 'cal', animal))])).toEqual([[JUNIPER, 'cd']]);
    expect(shown(pkg, [helper('cal', rows(b, 'cal', animal))], new Set([b.mediaID]))).toEqual([[JUNIPER, 'bc']]);
  });

  it('leaves out photos anyone else tagged Human, private ones, and file paths that are not their own', () => {
    const media = [a, b, c, photo('d', JUNIPER, { filePublic: 'false' }), photo('e', JUNIPER, { filePath: a.filePath }), f];
    const pkg = { deployments: [deployment(JUNIPER)], media, observations: rows(a, 'ana', human) };
    const helpers = [helper('ben', rows(a, 'ben', animal), rows(b, 'ben', animal), rows(f, 'ben', human)), helper('cal', rows(b, 'cal', human))];
    expect(shown(pkg, helpers)).toEqual([[JUNIPER, 'cf']]);
  });

  it('leaves out copies from a share and uploads with nothing left, newest first', () => {
    const pkg = {
      deployments: [deployment(JUNIPER), deployment(OWL), deployment('pine-flat_2026-11-20'), deployment('k3-1', 'share:k3')],
      media: [a, photo('b', OWL), photo('c', 'pine-flat_2026-11-20'), photo('d', 'k3-1')],
      observations: rows(photo('c', 'pine-flat_2026-11-20'), 'ana', animal),
    };
    expect(shown(pkg, [])).toEqual([[OWL, 'b'], [JUNIPER, 'a']]);
  });
});

describe('in a lab', () => {
  const s3 = { current: fakeS3() };
  let ben: Session;
  let ana: LabMember;
  let cal: LabMember;
  const labWith = (tagging: boolean, ...people: LabMember[]) => async () =>
    Response.json({ tagging, people: people.map((p) => ({ code: p.code, name: p.name, bucket: p.bucket.name })) });
  beforeEach(async () => {
    s3.current = fakeS3();
    vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) => s3.current.fetch(new Request(input, init)));
    const session = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ben', 'pw');
    ana = { code: 'ana', name: 'Ana', bucket: session.bucket.other('sparcd-next-ana') };
    cal = { code: 'cal', name: 'Cal', bucket: session.bucket.other('sparcd-next-cal') };
    ben = { ...session, name: 'Ben', code: 'ben', bucket: session.bucket.other('sparcd-next-ben'), gate: labWith(true, ana, cal) };
    await savePackage(ana.bucket, { deployments: () => [deployment(JUNIPER)], media: () => [a, b] }, { personName: 'Ana', lab });
    await savePackage(cal.bucket, { deployments: () => [deployment(OWL)], media: () => [photo('c', OWL)] }, { personName: 'Cal', lab });
  });
  afterEach(() => vi.unstubAllGlobals());

  const save = async (id: string, tags: PhotoTag[]) =>
    saveTags(ben, { personName: 'Ben', lab }, (await loadLabCard(ben, 'ana', JUNIPER, SPECIES))!, [id], () => tags, () => '2026-11-19T09:00:00-07:00');

  it("lists everyone's uploads, newest first, with whose they are, their progress and what this person tagged", async () => {
    await ana.bucket.putText(labTagsKey(JUNIPER, 'ben'), serializeTable('observations', rows(a, 'ben', animal)));
    const { cards, failed } = await readLabCards(ben, SPECIES);
    expect(cards.map((x) => [x.by?.name, x.deployment.deploymentID, x.photos, x.tagged, x.untagged, x.mine])).toEqual([
      ['Cal', OWL, 1, 0, 1, 0],
      ['Ana', JUNIPER, 2, 1, 1, 1],
    ]);
    expect(failed).toEqual([]);
  });

  it('counts all of an upload, so one the owner and others tagged is listed as done', async () => {
    const pine = photo('e', 'pine-flat_2026-11-20');
    await savePackage(
      cal.bucket,
      { deployments: (list) => [...list, deployment('pine-flat_2026-11-20')], media: (list) => [...list, pine], observations: () => rows(photo('c', OWL), 'cal', human) },
      { personName: 'Cal', lab },
    );
    await cal.bucket.putText(labTagsKey('pine-flat_2026-11-20', 'dee'), serializeTable('observations', rows(pine, 'dee', animal)));
    const { cards } = await readLabCards(ben, SPECIES);
    expect(cards.filter((x) => x.by?.code === 'cal').map((x) => [x.deployment.deploymentID, x.photos, x.tagged, x.untagged, x.mine])).toEqual([
      ['pine-flat_2026-11-20', 1, 1, 0, 0],
      [OWL, 1, 1, 0, 0],
    ]);
  });

  it('is empty with lab tagging off, even for an admin who may read everyone', async () => {
    ben = { ...ben, gate: labWith(false, ana, cal) };
    expect(await readLabCards(ben, SPECIES)).toEqual({ cards: [], failed: [] });
    expect(await loadLabCard(ben, 'ana', JUNIPER, SPECIES)).toBeNull();
  });

  it("names whose package couldn't be read, and keeps what was shown of theirs", async () => {
    const before = await readLabCards(ben, SPECIES);
    await ana.bucket.putText('media.csv', 'mediaID\n"unclosed');
    const now = await readLabCards(ben, SPECIES);
    expect(now.failed.map((p) => p.name)).toEqual(['Ana']);
    expect(now.cards.map((x) => x.by?.name)).toEqual(['Cal']);
    expect(keepShown(before, now).cards.map((x) => x.by?.name)).toEqual(['Cal', 'Ana']);
    expect(keepShown(null, now)).toBe(now);
  });

  it("lists a paused person's uploads for an admin, but none of them to tag", async () => {
    const lab = labWith(true, ana, cal);
    const people = [{ code: 'ana', status: 'paused' }, { code: 'cal', status: 'active' }];
    ben = { ...ben, admin: true, gate: async (path) => (path === '/-/admin/people' ? Response.json(people) : lab()) };
    const { cards } = await readLabCards(ben, SPECIES);
    expect(cards.map((x) => [x.by?.code, x.untagged, !!x.paused])).toEqual([
      ['cal', 1, false],
      ['ana', 2, true],
    ]);
    const everyone: Filters = { list: 'everyone', by: '', site: '', range: '' };
    expect(queueOf(cards, everyone, 'ben').map((x) => x.by?.code)).toEqual(['cal']);
    expect(await loadLabCard(ben, 'ana', JUNIPER, SPECIES)).toBeNull();
    expect(await loadLabCard(ben, 'cal', OWL, SPECIES)).not.toBeNull();
  });

  it("queues My uploads without reading the lab's, and Everyone's queues them when the lab can't be read", async () => {
    const asked: string[] = [];
    ben = { ...ben, gate: async (path) => (asked.push(path), Response.json({}, { status: 500 })) };
    const filters = (list: Filters['list']): Filters => ({ list, by: '', site: '', range: '' });
    expect(await readQueue(ben, filters('mine'))).toEqual([]);
    await savePackage(ben.bucket, { deployments: () => [deployment(OWL)], media: () => [photo('e', OWL)] }, { personName: 'Ben', lab });
    expect(asked).toEqual([]);
    const ids = (queue: Awaited<ReturnType<typeof readQueue>>) => (queue === 'failed' ? queue : queue.map((x) => x.deployment.deploymentID));
    expect(ids(await readQueue(ben, filters('mine')))).toEqual([OWL]);
    expect(asked).toEqual([]);
    expect(ids(await readQueue(ben, filters('everyone')))).toEqual([OWL]);
    expect(asked).toEqual(['/-/lab']);
  });

  it("opens an upload with its photos from the owner's storage and this person's tags", async () => {
    await ana.bucket.putText(labTagsKey(JUNIPER, 'ben'), serializeTable('observations', rows(a, 'ben', animal)));
    const card = (await loadLabCard(ben, 'ana', JUNIPER, SPECIES))!;
    expect(card).toMatchObject({ own: false, lab: { code: 'ana', name: 'Ana' } });
    expect(card.photos.map((m) => m.mediaID[0])).toEqual(['a', 'b']);
    expect([...card.tags]).toEqual([[a.mediaID, [bobcat]]]);
    expect(new URL(await card.imageUrl(a.mediaID, 'original')).pathname).toBe(`/sparcd-next-ana/${a.filePath}`);
    expect(await loadLabCard(ben, 'dan', JUNIPER, SPECIES)).toBeNull();
    expect(await loadLabCard(ben, 'ana', OWL, SPECIES)).toBeNull();
  });

  it("saves only this person's tags file in the owner's storage, keeping their tags on other photos", async () => {
    const files = new Set(s3.current.objects.keys());
    const before = await readPackage(ana.bucket);
    await save(a.mediaID, [bobcat]);
    await save(b.mediaID, [bobcat]);
    await save(a.mediaID, []);
    expect([...s3.current.objects.keys()].filter((k) => !files.has(k))).toEqual([`sparcd-next-ana/tags/${JUNIPER}/ben.csv`]);
    expect(await readPackage(ana.bucket)).toEqual(before);
    const stored = parseTable('observations', (await ana.bucket.getText(labTagsKey(JUNIPER, 'ben')))!);
    expect(stored.map((o) => [o.observationID, o.deploymentID, o.classifiedBy])).toEqual([[`${b.mediaID}-ben-1`, JUNIPER, 'ben']]);
    expect([...tagsFromRows(stored)]).toEqual([[b.mediaID, [bobcat]]]);
  });

  it('a refused write is a failed save', async () => {
    const card = (await loadLabCard(ben, 'ana', JUNIPER, SPECIES))!;
    s3.current.failures.push(404, 403);
    await expect(saveTags(ben, { personName: 'Ben', lab }, card, [a.mediaID], () => [bobcat], () => '2026-11-19T09:00:00-07:00')).rejects.toMatchObject({ status: 403 });
  });
});
